#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <string.h>
#include <wchar.h>

static HWND target;
static unsigned matched;

static BOOL CALLBACK find_game(HWND window, LPARAM unused) {
    wchar_t title[128], image[4096];
    if (!IsWindowVisible(window) || !GetWindowTextW(window, title, 128) || wcscmp(title, L"Minecraft"))
        return TRUE;
    DWORD pid, size = 4096;
    GetWindowThreadProcessId(window, &pid);
    HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!process)
        return TRUE;
    if (QueryFullProcessImageNameW(process, 0, image, &size)) {
        wchar_t *basename = wcsrchr(image, L'\\');
        if (basename && !_wcsicmp(basename + 1, L"Minecraft.Windows.exe")) {
            target = window;
            matched++;
        }
    }
    CloseHandle(process);
    return TRUE;
}

int main(int argc, char **argv) {
    EnumWindows(find_game, 0);
    if (matched != 1) {
        fprintf(stderr, "Expected one visible Minecraft Windows client, found %u\n", matched);
        return 2;
    }
    RECT rect;
    if (!GetClientRect(target, &rect) || rect.right <= 0 || rect.bottom <= 0)
        return 3;
    printf("Verified Minecraft client window %ldx%ld\n", rect.right, rect.bottom);
    if (argc == 1)
        return 0;
    if (argc == 2 && !strcmp(argv[1], "yield")) {
        PostMessageW(target, WM_KILLFOCUS, 0, 0);
        PostMessageW(target, WM_ACTIVATEAPP, 0, 0);
        return 0;
    }
    PostMessageW(target, WM_ACTIVATEAPP, 1, 0);
    PostMessageW(target, WM_ACTIVATE, WA_ACTIVE, 0);
    PostMessageW(target, WM_SETFOCUS, 0, 0);
    if (argc == 3 && !strcmp(argv[1], "key")) {
        int vk = 0;
        const char *key = argv[2];
        if (!strcmp(key, "enter")) vk = VK_RETURN;
        else if (!strcmp(key, "escape")) vk = VK_ESCAPE;
        else if (!strcmp(key, "tab")) vk = VK_TAB;
        else if (!strcmp(key, "down")) vk = VK_DOWN;
        else if (!strcmp(key, "right")) vk = VK_RIGHT;
        else if (!strcmp(key, "up")) vk = VK_UP;
        else if (!strcmp(key, "left")) vk = VK_LEFT;
        else if (key[0] && !key[1] && strchr("wasdce", key[0])) vk = key[0] - 'a' + 'A';
        if (!vk) return 4;
        DWORD scan = MapVirtualKeyW(vk, MAPVK_VK_TO_VSC);
        if (!PostMessageW(target, WM_KEYDOWN, vk, 1 | (scan << 16)))
            return 8;
        Sleep(vk == 'W' || vk == 'A' || vk == 'S' || vk == 'D' ? 450 : 180);
        if (!PostMessageW(target, WM_KEYUP, vk, 1 | (scan << 16) | 0xc0000000))
            return 9;
        return 0;
    }
    return 4;
}
