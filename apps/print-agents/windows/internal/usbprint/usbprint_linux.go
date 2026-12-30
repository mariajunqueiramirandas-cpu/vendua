package usbprint

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"
	"unicode"

	"golang.org/x/sys/unix"
)

const lpGetStatus = 0x060b // linux/lp.h

// List returns the printer-class USB devices usblp exposes as /dev/usb/lp*.
func List() ([]Device, error) {
	nodes, err := filepath.Glob("/sys/class/usbmisc/lp*")
	if err != nil {
		return nil, err
	}
	slices.Sort(nodes)
	var out []Device
	for _, node := range nodes {
		iface, err := filepath.EvalSymlinks(filepath.Join(node, "device"))
		if err != nil {
			continue
		}
		dev := filepath.Dir(iface)
		vid, okV := hex16(sysfs(dev, "idVendor"))
		pid, okP := hex16(sysfs(dev, "idProduct"))
		if !okV || !okP {
			continue
		}
		name := Name1284(sysfs(iface, "ieee1284_id"))
		if name == "" {
			name = cleanPrintable(strings.TrimSpace(sysfs(dev, "manufacturer") + " " + sysfs(dev, "product")))
		}
		out = append(out, Device{
			Path:     "/dev/usb/" + filepath.Base(node),
			VID:      vid,
			PID:      pid,
			Serial:   sysfs(dev, "serial"),
			Location: filepath.Base(dev),
			Name:     name,
		})
	}
	return out, nil
}

func sysfs(dir, name string) string {
	b, _ := os.ReadFile(filepath.Join(dir, name))
	return strings.TrimSpace(string(b))
}

func cleanPrintable(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsPrint(r) {
			return r
		}
		return -1
	}, s)
}

// 512 bytes fits cheap thermal printers' USB bulk buffers without stalling.
const chunk = 512

// Write sends data in small chunks, waiting for POLLOUT before each write and
// once more before close so Linux usblp finishes the final USB URB instead of
// unlinking it inside usblp_release().
func Write(ctx context.Context, d Device, timeout time.Duration, data []byte) error {
	fd, err := unix.Open(d.Path, unix.O_WRONLY|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	switch {
	case errors.Is(err, unix.ENOENT), errors.Is(err, unix.ENODEV), errors.Is(err, unix.ENXIO):
		return fmt.Errorf("%w: %v", ErrNotFound, err)
	case errors.Is(err, unix.EBUSY):
		return fmt.Errorf("%w: %v", ErrBusy, err)
	case errors.Is(err, unix.EACCES), errors.Is(err, unix.EPERM):
		return fmt.Errorf("%w: %v", ErrPermission, err)
	case err != nil:
		return err
	}
	defer unix.Close(fd)

	wrote := len(data) > 0
	deadline := time.Now().Add(timeout)
	for len(data) > 0 {
		if err := waitWritable(ctx, fd, deadline); err != nil {
			return err
		}
		n := min(len(data), chunk)
		w, err := unix.Write(fd, data[:n])
		if errors.Is(err, unix.EINTR) || errors.Is(err, unix.EAGAIN) || errors.Is(err, unix.EWOULDBLOCK) {
			continue
		}
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if errors.Is(err, unix.ENODEV) || errors.Is(err, unix.ENXIO) {
				return fmt.Errorf("%w: %v", ErrNotFound, err)
			}
			return withStatusFD(fd, err)
		}
		data = data[w:]
		deadline = time.Now().Add(timeout)
	}
	if wrote {
		// Critical drain: wait for usblp wcomplete==1 before close() unlinks URBs.
		if err := waitWritable(ctx, fd, time.Now().Add(timeout)); err != nil {
			return err
		}
	}
	return nil
}

func waitWritable(ctx context.Context, fd int, deadline time.Time) error {
	pollFds := []unix.PollFd{{Fd: int32(fd), Events: unix.POLLOUT}}
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		rem := time.Until(deadline)
		if rem <= 0 {
			return withStatusFD(fd, ErrTimeout)
		}
		slice := min(rem, 100*time.Millisecond)
		ms := max(int(slice.Milliseconds()), 1)
		pollFds[0].Revents = 0
		n, err := unix.Poll(pollFds, ms)
		if errors.Is(err, unix.EINTR) {
			continue
		}
		if err != nil {
			return err
		}
		if n == 0 {
			continue
		}
		rev := pollFds[0].Revents
		if rev&unix.POLLNVAL != 0 {
			return ErrNotFound
		}
		if rev&(unix.POLLERR|unix.POLLHUP) != 0 {
			return withStatusFD(fd, syscall.EIO)
		}
		if rev&unix.POLLOUT != 0 {
			return nil
		}
	}
}

// ReadStatus queries the Linux usblp LPGETSTATUS byte for path.
func ReadStatus(path string) (byte, error) {
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	if err != nil {
		fd, err = unix.Open(path, unix.O_WRONLY|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
		if err != nil {
			switch {
			case errors.Is(err, unix.ENOENT), errors.Is(err, unix.ENODEV), errors.Is(err, unix.ENXIO):
				return 0, fmt.Errorf("%w: %v", ErrNotFound, err)
			case errors.Is(err, unix.EBUSY):
				return 0, fmt.Errorf("%w: %v", ErrBusy, err)
			case errors.Is(err, unix.EACCES), errors.Is(err, unix.EPERM):
				return 0, fmt.Errorf("%w: %v", ErrPermission, err)
			default:
				return 0, err
			}
		}
	}
	defer unix.Close(fd)
	status, err := unix.IoctlGetInt(fd, lpGetStatus)
	if err != nil {
		return 0, err
	}
	return byte(status), nil
}

func withStatusFD(fd int, err error) error {
	status, serr := unix.IoctlGetInt(fd, lpGetStatus)
	if serr == nil && PaperOut(byte(status)) {
		return fmt.Errorf("%w: %v", ErrPaperOut, err)
	}
	return err
}
