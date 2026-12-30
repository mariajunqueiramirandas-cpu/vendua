# Venduá Impressora — Linux (Arch)

The store-side print agent for Linux. Core renders every ticket: the agent keeps an SSE stream
open to Core, writes each finished job's bytes to the printer and reports the result. It never
builds receipt layout itself.

It runs on CUPS queue names, USB printers at `/dev/usb/lp*`, network printers on TCP port
9100, and serial printers.

## Build

From `apps/print-agents/windows` (the Go sources live there for every platform):

```sh
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath \
  -ldflags "-s -w -X main.version=$(cat ../VERSION)" \
  -o vendua-impressora-linux-amd64 .
```

Place the resulting binary in this directory. CI builds it as
`vendua-impressora-linux-amd64` and publishes it in the GitHub release; it is never
committed here (see `.gitignore`).

## Package

```sh
cd apps/print-agents/linux
makepkg -f
```

The PKGBUILD reads `pkgver` from `../VERSION` and expects the binary in this directory.

## Install

```sh
sudo pacman -U vendua-impressora-x86_64.pkg.tar.zst
```

The package installs `/usr/bin/vendua-impressora`, an XDG autostart entry at
`/etc/xdg/autostart/vendua-impressora.desktop`, and a udev rule that grants the logged-in
desktop user access to USB/serial printers.

## Starting it

The desktop session starts it (UWSM and other XDG-compliant sessions read
`/etc/xdg/autostart`). It lives in the tray; without a display or a session D-Bus it falls back
to headless mode and logs to stdout. State, configuration and `agent.log` live in
`~/.config/vendua-impressora`.

Flags: `-api`, `-data`, `-update-url`, `-headless`, `-no-install`, `-no-open-panel`,
`-no-auto-update`, `-debug`, `-doctor`, `-fix`, `-test-print`, `-paper`, `-version`.
Later startups open the admin panel in Chrome (falling back to the default browser) unless
`-no-open-panel` is set; `-data` skips the self-install.

## Updates

The pacman package is updated by pacman; it never self-updates, and its binary in
`/usr/bin` is not replaced by the agent. A standalone binary you install yourself
(self-install, outside pacman) auto-updates from the GitHub release: it requires the sha256
published in `version.json`, runs the candidate with `-version`, replaces itself atomically and
restarts once no print job is in flight (`-no-auto-update` turns it off).

## Printers

- **CUPS**: use the queue name (for example `POS58` or `EPSON_TM_T20`). The agent checks whether
  the queue is disabled/paused before sending, tries `cupsenable`/`cupsaccept`, and verifies the
  job leaves the queue (canceling and reporting an error if CUPS stalls).
- **USB**: `/dev/usb/lp0`; the udev rule shipped in the package permits access for the logged-in
  desktop user and sets `power/control="on"` to stop USB autosuspend after reboot.
- **Network**: `host:9100` (raw TCP).
- **Serial**: `/dev/ttyUSB0` or `/dev/ttyACM0`.

If CUPS itself still refuses the job, add the user to the `lp` group and log in again.

## Troubleshooting

Run the built-in diagnostics anytime (even while the tray agent is running):

```sh
vendua-impressora -doctor
vendua-impressora -doctor -fix   # tenta reativar filas CUPS e desativar USB autosuspend
```

You can also run a direct local ESC/POS test ticket with live USB/CUPS trace:

```sh
vendua-impressora -test-print usb -paper 58
vendua-impressora -test-print POS58 -paper 58
vendua-impressora -test-print /dev/usb/lp0 -paper 80
vendua-impressora -test-print tcp:192.168.0.50:9100
```

From the tray icon menu, **Diagnóstico de impressoras** generates and opens
`~/.config/vendua-impressora/diagnostico.txt`. At every startup, a summary of local USB, udev,
and CUPS warnings/errors is also written to `~/.config/vendua-impressora/agent.log`.

### Common Arch Linux issues

- **Printer only works after unplugging/replugging USB after reboot**: USB autosuspend put the
  printer controller to sleep. Upgrade to `0.3.2+` (the updated udev rule sets
  `power/control="on"` and the `.install` hook triggers `udevadm` automatically), or run
  `sudo vendua-impressora -doctor -fix` once.
- **CUPS `usb://` and `/dev/usb/lp*` conflict**: both CUPS (`libusb`) and direct USB (`usblp`)
  compete for the same thermal printer. Pick one:
  - Prefer direct USB (`usb` in the admin) and exclude the CUPS queue in the admin; or
  - Keep CUPS and set `sudo lpadmin -p <FILA> -o printer-error-policy=retry-job` (optionally
    blacklist `usblp` under `/etc/modprobe.d/`).
- **Direct USB prints garbled or only the top strip**: fixed in `0.3.2` by writing 512-byte
  chunks and waiting for `POLLOUT` drain before closing `/dev/usb/lp*` so `usblp` does not unlink
  the final USB URB early.

