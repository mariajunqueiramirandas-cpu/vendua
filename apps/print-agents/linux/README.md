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
`-no-auto-update`, `-debug`, `-version`. Later startups open the admin panel in Chrome
(falling back to the default browser) unless `-no-open-panel` is set; `-data` skips the
self-install.

## Updates

The pacman package is updated by pacman; it never self-updates, and its binary in
`/usr/bin` is not replaced by the agent. A standalone binary you install yourself
(self-install, outside pacman) auto-updates from the GitHub release: it requires the sha256
published in `version.json`, runs the candidate with `-version`, replaces itself atomically and
restarts once no print job is in flight (`-no-auto-update` turns it off).

## Printers

- **CUPS**: use the queue name (for example `EPSON_TM_T20`).
- **USB**: `/dev/usb/lp0`; the udev rule shipped in the package already permits it.
- **Network**: `host:9100` (raw TCP).
- **Serial**: `/dev/ttyUSB0` or `/dev/ttyACM0`.

If CUPS itself still refuses the job, add the user to the `lp` group and log in again.
