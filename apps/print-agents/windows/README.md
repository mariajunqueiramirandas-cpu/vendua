# Venduá Impressora (Windows and Linux)

The store-side print agent. It pairs with a store (device-code flow, approved in the admin),
keeps an SSE stream open to Core, and writes the already-encoded ESC/POS bytes of each job to
the right local printer. On Windows: a print queue (winspool, RAW), a USB printer directly (no
driver), a Bluetooth printer paired in Windows, a network printer (raw TCP 9100) or a COM port.
On Linux: a CUPS queue (`lp -o raw`), `/dev/usb/lp*`, a network printer (raw TCP 9100) or a
serial port. It never builds ticket content; the contract with Core is the shared print-agent
spec (`/admin/v1/agent/*`). The Linux release packaging lives in `../linux/`.

## Build

```sh
# Windows exe (no cgo; what CI publishes)
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath \
  -ldflags "-H windowsgui -s -w -X main.version=$(cat ../VERSION)" -o vendua-impressora.exe .

# Linux dev binary
go build -o vendua-impressora .

# Linux release binary (static; what CI publishes and the self-updater installs)
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath \
  -ldflags "-s -w -X main.version=$(cat ../VERSION)" -o ../linux/vendua-impressora-linux-amd64 .

# Checks
gofmt -l . && go vet ./... && GOOS=windows go vet ./... && go test -race ./...
```

## Flags

| flag              | meaning                                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| `-api URL`        | Core base URL. Default `$VENDUA_API`, else `https://painel.vendua.com.br`.                               |
| `-data DIR`       | Config, finished-jobs store and log. Setting it also skips the self-install on Windows and Linux.        |
| `-update-url URL` | Release manifest (`version.json`). Default is the GitHub release; the Linux asset is fetched beside it.  |
| `-headless`       | No tray; status and the pairing code go to stdout. Default on Linux with no `DISPLAY`/`WAYLAND_DISPLAY`. |
| `-no-install`     | Windows and Linux: run where it is, without installing or enabling autostart.                            |
| `-no-open-panel`  | Do not open the admin panel in Chrome on startup.                                                        |
| `-no-auto-update` | Linux: never install updates automatically.                                                              |
| `-debug`          | Debug logging.                                                                                           |
| `-version`        | Print the version and exit.                                                                              |

Local end-to-end run against a dev Core:
`go run . -headless -api http://localhost:8787 -data /tmp/vendua-agent`, then approve the code it logs.

## Where things live

- Windows: the first run copies the exe to `%LOCALAPPDATA%\Vendua\Impressora\vendua-impressora.exe`,
  strips its `Zone.Identifier` stream, sets `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`
  `VenduaImpressora`, starts the installed copy and exits. Running a newer download asks the
  running copy to quit, replaces the exe and starts it. "Sair" in the tray only exits;
  autostart stays. On startup (after the first run, which opens the pairing approval page
  instead), it automatically opens a Google Chrome tab to `<api>/admin/` (falling back to the
  default browser if Chrome is not installed).
- Data dir (Windows: the install dir above; Linux: `~/.config/vendua-impressora`):
  `config.json` (Core URL, store name, last printer set, token: DPAPI-sealed on Windows,
  plain in a 0600 file on Linux), `finished.json` (last 200 job results, so redelivered jobs
  are not printed twice), `agent.log` (rotated at 1 MB, one `agent.log.1` kept).
  The tray's "Abrir log" opens `agent.log` (Notepad on Windows), and a failed "Imprimir teste"
  shows an alert with the cause. The status line says why it is offline (no internet, Core down,
  certificate refused because of the PC's clock, …).
- Linux: a standalone binary installs itself on first run into
  `~/.local/share/vendua-impressora/vendua-impressora`, writes
  `~/.config/autostart/vendua-impressora.desktop` and starts the installed copy. A binary under
  `/usr` (the Arch package) is left alone: pacman owns it. The Arch package also installs the
  autostart entry and a udev rule that grants the logged-in user access to `/dev/usb/lp*`,
  `ttyUSB*` and `ttyACM*`. On startup (after the first run, which opens the pairing approval page
  instead), it opens a Chrome tab to `<api>/admin/`, falling back to the default browser.

## Updates

`version.json` on the release is polled at startup and every 6 h. Windows keeps the "Baixar
atualização" item, which opens the release download. On Linux the standalone copy updates
itself: it downloads `vendua-impressora-linux-amd64`, requires the sha256 published in
`version.json`, runs the candidate with `-version`, replaces itself atomically and restarts once
no print job is in flight. `-no-auto-update` turns that off. A pacman-installed copy is never
replaced under pacman; its tray item opens the release package instead.

## Printers without a driver (USB)

Most USB thermal printers are USB printer-class devices. Windows binds its own `usbprint.sys` to
them on plug-in, with or without the vendor's driver, and registers a
`GUID_DEVINTERFACE_USBPRINT` interface. `internal/usbprint` lists those interfaces and writes to
them with `CreateFile`/`WriteFile`, so it needs no admin rights and installs nothing. The
printer's IEEE 1284 ID gives its name ("EPSON TM-T20II"). The address is the Android agent's:
`vid:pid`, plus `:serial` when the printer has one, plus `:p<port>` only for identical serial-less
printers. A lone printer keeps printing when it is moved to another USB port.

When a vendor driver is installed, the same printer also has a print queue on a `USBnnn` port.
Discovery then reports only the queue, unless Core already knows the USB entry (it was set up
before the driver went in), so the merchant doesn't see it twice. Writing directly also fails
honestly: a printer that is off, out of paper or has its cover open times out (a chunk not taken
within 20 s), and the printer's status byte turns that into "sem papel" when it says so. A queue
would hold the job instead.

Not covered: printers whose USB interface is vendor-specific rather than printer-class. They
still need the vendor's driver and print through its queue (or its virtual COM port).

The spooler path refuses a paused queue or one set to "Usar impressora offline", which would
otherwise hold the job and be reported as printed. Queues on v4 (XPS) drivers, which reject RAW,
get the job as `XPS_PASS`.

## Bluetooth

Pairing a Bluetooth (SPP) printer in Windows' settings makes an outgoing virtual COM port for it,
and usually an incoming one that nothing prints through. `internal/btserial` reads both from
`HKLM\SYSTEM\CurrentControlSet\Enum\BTHENUM` (each instance ID ends in the remote address, all
zeros for incoming ports) and the paired name from `Services\BTHPORT\Parameters\Devices`.
Discovery reports the printer as `bt:AA:BB:CC:DD:EE:FF`, kind `bluetooth`, like the Android
agent, and leaves out its incoming port. A job looks up the printer's current COM port by MAC, so
re-pairing (which can renumber the port) doesn't break it. Opening the port is what connects: a
printer that is off, out of range or connected to another device fails there. After the write
the agent waits 400 ms before closing, since cheap printers drop the end of a ticket when the
link closes right away. A Bluetooth port set up as a plain serial printer before this keeps
being reported as one, so it doesn't turn up absent.

Bluetooth Low Energy printers (no SPP) are not supported.

## Layout

`main.go` wires things up. `internal/agent` is the state machine (pairing → stream → jobs,
discovery reports, update checks); `internal/api` the HTTP + SSE client; `internal/jobs` the
per-printer FIFO workers and finished store; `internal/printer` the transports;
`internal/usbprint` the driverless USB transport; `internal/btserial` the Bluetooth COM ports; `internal/discovery` queues, COM ports, USB
devices and the /24 port-9100 probe; `internal/tray` the tray menu and generated icons. OS-specific code sits in `_windows.go` / `_linux.go` files.

## SmartScreen and Smart App Control

The exe is not code-signed yet, and that is what merchants run into:

- **SmartScreen** (every Windows): the downloaded exe shows "O Windows protegeu o computador".
  The merchant clicks **Mais informações → Executar assim mesmo** once. The installed copy has
  no mark of the web, so it is not asked again at boot.
- **Smart App Control** (Windows 11 clean installs where it is on): unsigned apps are blocked
  outright, with no override short of turning Smart App Control off for good. Those stores
  cannot use the agent until releases are signed (Authenticode, ideally EV or Azure Trusted
  Signing).

Until then, support should expect the SmartScreen step and should not tell merchants to turn
off Smart App Control.
