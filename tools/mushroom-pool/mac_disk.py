"""Disk admission policy shared by both Mac Java dispatchers."""

import os


MAC_DISK_CEILING_PERCENT = 85


def volume_has_room(path):
    usage = os.statvfs(path)
    used = usage.f_blocks - usage.f_bfree
    return used * 100 < (used + usage.f_bavail) * MAC_DISK_CEILING_PERCENT


def mac_disk_has_room(qa_home, workspace):
    return volume_has_room(qa_home) and volume_has_room(workspace)
