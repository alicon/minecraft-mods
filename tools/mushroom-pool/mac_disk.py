"""Disk admission based on the space available to the worker."""

import os


MAC_DISK_CEILING_PERCENT = 85


def volume_has_room(path, ceiling=MAC_DISK_CEILING_PERCENT):
    usage = os.statvfs(path)
    used = usage.f_blocks - usage.f_bfree
    return used * 100 < (used + usage.f_bavail) * ceiling


def mac_disk_has_room(qa_home, workspace):
    return volume_has_room(qa_home) and volume_has_room(workspace)
