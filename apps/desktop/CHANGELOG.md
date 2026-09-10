# Changelog

## 0.1.2 (development)

- Accept protocol 6 hosts with sealed-record readings, while retaining protocol 5 compatibility.

## 0.1.1 (development)

- Route native Cmd-Q and Dock Quit through the same ownership confirmation and child shutdown
  as the tray. Tauri's ExitRequested event does not cover those macOS paths.

## 0.1.0 (development)

- Attach a native window and template tray to the butler; own and stop only a child started by
  this app. Read the global seat, running version and presence-independent debt from the host.
