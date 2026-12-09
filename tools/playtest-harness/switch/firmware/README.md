# ESP32-S3 firmware used by the Switch rig

The driver speaks the SwitchNet v3 controller protocol. The tested rig uses
[d0vere/SwitchNet](https://github.com/d0vere/SwitchNet) at
`529458d1a2ed18659d466d35e6011f95aa37f172` with the adjacent patch.
The patch is derived from SwitchNet and uses its [AGPL-3.0 license](https://github.com/d0vere/SwitchNet/blob/529458d1a2ed18659d466d35e6011f95aa37f172/LICENSE).

Apply the patch in that checkout with `git apply --unidiff-zero PATH_TO_PATCH`. Build with Arduino-ESP32 3.3.11 using the
generic ESP32-S3, USB-OTG/TinyUSB, and 8 MB flash. The working board has a
DIO 40 MHz bootloader and the patched app, partition table, and boot app data
at the offsets in SwitchNet's build guide. The application uses the upstream
dual-interface path. The retail Switch accepted the slot 2 controller in the
verified one-cable run. Qualify each slot separately before relying on two
simultaneous controllers.

The patch detaches USB when no controller session is active and keeps a
checksummed Wi-Fi profile that the app reads through a memory-mapped partition.
On the rig, the normal flash-read path could not load the settings after
restart. The working board was recovered by copying the profile it had already
saved into that partition over its programming cable. The fresh-board setup
portal with this fallback has not been exercised from blank flash. Set up a
new board on the bench and verify it reboots on the intended LAN before using it
on a Switch. Leave firmware binaries, device backups, and Wi-Fi data out of Git.
