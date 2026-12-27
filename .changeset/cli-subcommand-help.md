---
"alineo-cli": patch
---

`alineo <command> --help` (or `-h`) now prints that command's usage and runs nothing. Before, no command read the flag, so `alineo init --help` ran a real init and recreated the OpenSandbox and alineod containers. `alineo --help` now exits 0.
