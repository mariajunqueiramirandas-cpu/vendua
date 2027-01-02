package printer

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

var (
	runCmd = func(ctx context.Context, stdin []byte, name string, args ...string) ([]byte, error) {
		cmd := exec.CommandContext(ctx, name, args...)
		if stdin != nil {
			cmd.Stdin = bytes.NewReader(stdin)
		}
		cmd.Env = append(os.Environ(), "LC_ALL=C")
		return cmd.CombinedOutput()
	}
	spoolerVerifyTimeout = 8 * time.Second
	spoolerPollInterval  = 250 * time.Millisecond
	spoolerStallAfter    = 3 * time.Second
)

var cupsJobIDRe = regexp.MustCompile(`request id is (\S+)`)

func (s *Sender) sendSpooler(ctx context.Context, queue string, data []byte) error {
	start := time.Now()
	log := s.log()

	// 1. Pre-check queue state and try recovering a disabled queue before queuing.
	stOut, stErr := runCmd(ctx, nil, "lpstat", "-p", queue)
	stText := strings.TrimSpace(string(stOut))
	if stErr != nil {
		if errors.Is(stErr, exec.ErrNotFound) {
			return &Error{Msg: "Fila de impressão indisponível (CUPS não instalado)", Err: stErr, Permanent: true}
		}
		if err := classifyCUPSError(queue, stText, stErr); err != nil {
			return err
		}
	}
	if isCUPSDisabled(stText) {
		log.Warn("cups queue disabled, attempting auto-enable", "queue", queue, "status", stText)
		_, _ = runCmd(ctx, nil, "cupsenable", queue)
		_, _ = runCmd(ctx, nil, "cupsaccept", queue)
		stOut2, _ := runCmd(ctx, nil, "lpstat", "-p", queue)
		stText2 := strings.TrimSpace(string(stOut2))
		if isCUPSDisabled(stText2) {
			return &Error{
				Msg:       "Fila pausada no CUPS (" + queue + ") — rode: sudo cupsenable " + queue,
				Err:       errors.New(stText2),
				Permanent: true,
			}
		}
		log.Info("cups queue re-enabled", "queue", queue)
	}

	// 2. Submit raw ESC/POS bytes to CUPS.
	out, err := runCmd(ctx, data, "lp", "-d", queue, "-o", "raw")
	outText := strings.TrimSpace(string(out))
	if err != nil {
		if errors.Is(err, exec.ErrNotFound) {
			return &Error{Msg: "Fila de impressão indisponível (CUPS não instalado)", Err: err, Permanent: true}
		}
		low := strings.ToLower(outText)
		if strings.Contains(low, "not accepting") || strings.Contains(low, "rejecting") {
			log.Warn("cups queue rejecting jobs, attempting cupsaccept", "queue", queue, "out", outText)
			_, _ = runCmd(ctx, nil, "cupsaccept", queue)
			out2, err2 := runCmd(ctx, data, "lp", "-d", queue, "-o", "raw")
			if err2 == nil {
				outText = strings.TrimSpace(string(out2))
				err = nil
			} else {
				return &Error{
					Msg:       "Fila recusando pedidos no CUPS (" + queue + ") — rode: sudo cupsaccept " + queue,
					Err:       fmt.Errorf("%w: %s", err2, strings.TrimSpace(string(out2))),
					Permanent: true,
				}
			}
		}
		if err != nil {
			if classified := classifyCUPSError(queue, outText, err); classified != nil {
				return classified
			}
			return &Error{Msg: "Falha ao enviar para a impressora (" + queue + ")", Err: fmt.Errorf("%w: %s", err, outText)}
		}
	}

	// 3. Verify the job actually leaves the queue instead of blindly trusting lp exit 0.
	jobID := parseCUPSJobID(outText)
	if jobID == "" {
		log.Debug("cups job submitted without parsed id", "queue", queue, "out", outText, "bytes", len(data))
		return nil
	}
	log.Debug("cups job submitted", "queue", queue, "jobId", jobID, "bytes", len(data))

	deadline := time.Now().Add(spoolerVerifyTimeout)
	var stallSince time.Time
	for {
		jobsOut, jerr := runCmd(ctx, nil, "lpstat", "-W", "not-completed", "-o", queue)
		if jerr == nil && !containsJobID(string(jobsOut), jobID) {
			finalOut, _ := runCmd(ctx, nil, "lpstat", "-p", queue)
			finalText := strings.TrimSpace(string(finalOut))
			if isCUPSDisabled(finalText) {
				return &Error{
					Msg: "Fila pausada no CUPS (" + queue + "): " + cupsReason(finalText),
					Err: errors.New(finalText),
				}
			}
			log.Info("cups job completed", "queue", queue, "jobId", jobID, "ms", time.Since(start).Milliseconds())
			return nil
		}

		curOut, _ := runCmd(ctx, nil, "lpstat", "-p", queue)
		curText := strings.TrimSpace(string(curOut))
		if isCUPSDisabled(curText) {
			_, _ = runCmd(ctx, nil, "cancel", jobID)
			return &Error{
				Msg: "Fila pausada no CUPS (" + queue + "): " + cupsReason(curText),
				Err: errors.New(curText),
			}
		}
		if isCUPSStall(curText) {
			if stallSince.IsZero() {
				stallSince = time.Now()
			}
			if time.Since(stallSince) >= spoolerStallAfter {
				_, _ = runCmd(ctx, nil, "cancel", jobID)
				return &Error{
					Msg: "CUPS sem resposta da impressora (" + queue + "): " + cupsReason(curText),
					Err: errors.New(curText),
				}
			}
		} else {
			stallSince = time.Time{}
		}

		if time.Now().After(deadline) {
			log.Warn("cups job still queued after verify window", "queue", queue, "jobId", jobID, "status", curText, "ms", time.Since(start).Milliseconds())
			return nil
		}
		t := time.NewTimer(spoolerPollInterval)
		select {
		case <-ctx.Done():
			t.Stop()
			return ctx.Err()
		case <-t.C:
		}
	}
}

func classifyCUPSError(queue, outText string, err error) error {
	low := strings.ToLower(outText)
	switch {
	case strings.Contains(outText, "does not exist"),
		strings.Contains(outText, "Unknown destination"),
		strings.Contains(outText, "Invalid destination"):
		return &Error{Msg: "Impressora não encontrada (" + queue + ")", Err: fmt.Errorf("%w: %s", err, outText), Permanent: true}
	case strings.Contains(low, "scheduler is not running"),
		strings.Contains(low, "bad file descriptor"),
		strings.Contains(low, "connection refused"):
		return &Error{Msg: "Serviço CUPS parado — rode: sudo systemctl enable --now cups", Err: fmt.Errorf("%w: %s", err, outText)}
	}
	return nil
}

func parseCUPSJobID(out string) string {
	m := cupsJobIDRe.FindStringSubmatch(out)
	if len(m) < 2 {
		return ""
	}
	return m[1]
}

func containsJobID(out, jobID string) bool {
	for _, line := range strings.Split(out, "\n") {
		fields := strings.Fields(line)
		if len(fields) > 0 && fields[0] == jobID {
			return true
		}
	}
	return false
}

func isCUPSDisabled(status string) bool {
	return strings.Contains(strings.ToLower(status), "disabled since")
}

var cupsStallMarkers = []string{
	"waiting for printer to become available",
	"unplugged or turned off",
	"unable to open",
	"unable to send data",
	"no such device",
	"filter failed",
}

func isCUPSStall(status string) bool {
	low := strings.ToLower(status)
	for _, m := range cupsStallMarkers {
		if strings.Contains(low, m) {
			return true
		}
	}
	return false
}

func cupsReason(status string) string {
	lines := strings.Split(status, "\n")
	chosen := ""
	for _, line := range lines {
		l := strings.TrimSpace(line)
		if l == "" {
			continue
		}
		if chosen == "" {
			chosen = l
		}
		low := strings.ToLower(l)
		if isCUPSStall(l) || strings.Contains(low, "disabled since") {
			chosen = l
			break
		}
	}
	if len([]rune(chosen)) > 96 {
		r := []rune(chosen)
		return string(r[:93]) + "..."
	}
	return chosen
}

var baudRates = map[int]uint32{
	1200: unix.B1200, 2400: unix.B2400, 4800: unix.B4800, 9600: unix.B9600,
	19200: unix.B19200, 38400: unix.B38400, 57600: unix.B57600,
	115200: unix.B115200, 230400: unix.B230400,
}

func sendSerial(ctx context.Context, port string, baud int, writeTimeout time.Duration, data []byte) error {
	speed, ok := baudRates[baud]
	if !ok {
		return &Error{Msg: fmt.Sprintf("Velocidade inválida para %s", port), Permanent: true}
	}
	path := port
	if !strings.HasPrefix(path, "/") {
		path = "/dev/" + path
	}
	// O_NONBLOCK keeps open from waiting on carrier detect and lets the
	// runtime poller enforce the write deadline.
	f, err := os.OpenFile(path, os.O_WRONLY|syscall.O_NOCTTY|syscall.O_NONBLOCK, 0)
	if err != nil {
		if errors.Is(err, os.ErrPermission) {
			return &Error{Msg: "Sem permissão na porta serial " + port + " (grupo uucp ou regra udev)", Err: err, Permanent: true}
		}
		return &Error{Msg: "Porta serial " + port + " indisponível", Err: err}
	}
	defer f.Close()
	if err := setRaw(f, speed); err != nil {
		return &Error{Msg: "Porta serial " + port + " indisponível", Err: err}
	}
	stop := context.AfterFunc(ctx, func() { _ = f.SetWriteDeadline(time.Now()) })
	defer stop()
	_ = f.SetWriteDeadline(time.Now().Add(serialBudget(writeTimeout, baud, len(data))))
	if _, err := f.Write(data); err != nil {
		return &Error{Msg: "Falha ao enviar para a impressora (" + port + ")", Err: err}
	}
	return nil
}

func setRaw(f *os.File, speed uint32) error {
	rc, err := f.SyscallConn()
	if err != nil {
		return err
	}
	var terr error
	err = rc.Control(func(fd uintptr) {
		t, err := unix.IoctlGetTermios(int(fd), unix.TCGETS)
		if err != nil {
			terr = err
			return
		}
		t.Iflag &^= unix.IGNBRK | unix.BRKINT | unix.PARMRK | unix.ISTRIP | unix.INLCR | unix.IGNCR | unix.ICRNL | unix.IXON | unix.IXOFF
		t.Oflag &^= unix.OPOST
		t.Lflag &^= unix.ECHO | unix.ECHONL | unix.ICANON | unix.ISIG | unix.IEXTEN
		t.Cflag &^= unix.CSIZE | unix.PARENB | unix.CSTOPB | unix.CRTSCTS | unix.CBAUD
		t.Cflag |= unix.CS8 | unix.CLOCAL | unix.CREAD | speed
		t.Ispeed, t.Ospeed = speed, speed
		terr = unix.IoctlSetTermios(int(fd), unix.TCSETS, t)
	})
	if err != nil {
		return err
	}
	return terr
}

func sendBluetooth(context.Context, string, time.Duration, []byte) error {
	return &Error{Msg: "Tipo de impressora não suportado neste computador", Permanent: true}
}
