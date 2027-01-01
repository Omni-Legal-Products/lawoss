// Windows x64/ARM64 test sampler. A private job captures the application's full
// lifetime even when a detached worker outlives the launcher that created it.
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0a00
#endif
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <winternl.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>

static BOOL launch(HANDLE job, const WCHAR *exe, PROCESS_INFORMATION *app) {
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, (DWORD)sizeof(limits))) return FALSE;

    // Assign the job at process creation. No descendants can escape in the time
    // between CreateProcess and AssignProcessToJobObject. Don't leak the RPC pipes.
    SIZE_T size = 0;
    InitializeProcThreadAttributeList(NULL, 2, 0, &size);
    STARTUPINFOEXW si = {0};
    si.StartupInfo.cb = (DWORD)sizeof(si);
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    si.lpAttributeList = malloc(size);
    if (!si.lpAttributeList || !InitializeProcThreadAttributeList(si.lpAttributeList, 2, 0, &size)) {
        free(si.lpAttributeList);
        return FALSE;
    }
    SECURITY_ATTRIBUTES inherit = { (DWORD)sizeof(inherit), NULL, TRUE };
    HANDLE self = GetCurrentProcess();
    HANDLE handles[] = { CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &inherit,
                                    OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL), NULL };
    BOOL ok = FALSE;
    WCHAR command[32768];
    if (handles[0] != INVALID_HANDLE_VALUE &&
        DuplicateHandle(self, GetStdHandle(STD_ERROR_HANDLE), self, &handles[1], 0, TRUE, DUPLICATE_SAME_ACCESS) &&
        UpdateProcThreadAttribute(si.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST, &job, sizeof(job), NULL, NULL) &&
        UpdateProcThreadAttribute(si.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles, sizeof(handles), NULL, NULL) &&
        swprintf_s(command, _countof(command), L"\"%ls\"", exe) > 0) {
        si.StartupInfo.hStdInput = handles[0];
        si.StartupInfo.hStdOutput = si.StartupInfo.hStdError = handles[1];
        ok = CreateProcessW(exe, command, NULL, NULL, TRUE, EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED,
                            NULL, NULL, &si.StartupInfo, app);
    }
    if (handles[0] != INVALID_HANDLE_VALUE) CloseHandle(handles[0]);
    if (handles[1]) CloseHandle(handles[1]);
    DeleteProcThreadAttributeList(si.lpAttributeList);
    free(si.lpAttributeList);
    return ok;
}

// Only emit known role markers from owned processes. Never export argv or paths.
static const char *role(HANDLE job, DWORD pid) {
    static const char *markers[] = {
        "--type=gpu-process", "--type=renderer", "--type=utility", "native-worker.cjs",
        "ocr-worker.cjs", "layout-worker.cjs", "lawoss-engine-watchdog", "run.mjs", "npm-cli.js", "serve"
    };
    static union { UNICODE_STRING line; BYTE bytes[66000]; } data;
    HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!process) return "";
    BOOL owned = FALSE;
    // ProcessCommandLineInformation = 60. A restricted process is still counted.
    BOOL read = IsProcessInJob(process, job, &owned) && owned &&
        NtQueryInformationProcess(process, (PROCESSINFOCLASS)60, &data, (ULONG)(sizeof(data) - sizeof(WCHAR)), NULL) == 0;
    CloseHandle(process);
    if (!read || !data.line.Length || !data.line.Buffer ||
        (BYTE *)data.line.Buffer < data.bytes || (BYTE *)data.line.Buffer >
        data.bytes + sizeof(data) - sizeof(WCHAR) - data.line.Length) return "";
    data.line.Buffer[data.line.Length / sizeof(WCHAR)] = 0;
    int count;
    WCHAR **args = CommandLineToArgvW(data.line.Buffer, &count);
    if (!args) return "";
    const char *result = "";
    for (int i = 0; i < count && !*result; i++) {
        const WCHAR *name = args[i];
        if (!wcschr(name, L'=')) {
            const WCHAR *slash = wcsrchr(name, L'\\');
            if (slash) name = slash + 1;
            slash = wcsrchr(name, L'/');
            if (slash) name = slash + 1;
        }
        for (size_t j = 0; j < _countof(markers); j++) {
            const char *marker = markers[j];
            size_t k = 0;
            while (marker[k] && name[k] == (WCHAR)marker[k]) k++;
            if (!marker[k] && !name[k]) { result = marker; break; }
        }
    }
    LocalFree(args);
    return result;
}

// SystemProcessInformation's 64-bit prefix on Windows 10 and later. The SDK
// reserves this field; WorkingSetPrivateSize is resident bytes, not commit or RSS.
// https://ntdocs.eeacks.cc/system_process_information
typedef struct {
    ULONG next, threads;
    LONGLONG workingSetPrivateSize;
    BYTE timing[40];
    UNICODE_STRING image;
    LONG priority;
    ULONG_PTR pid, ppid;
} Process;
_Static_assert(offsetof(Process, pid) == 80 && sizeof(Process) == 96, "Use a native 64-bit compiler");

static const char *imageName(const UNICODE_STRING *image) {
    if (!image->Buffer) return "app";
    size_t n = image->Length / sizeof(WCHAR);
    if (n >= 8 && !_wcsnicmp(image->Buffer, L"opencode", 8)) return "opencode.exe";
    if (n >= 12 && !_wcsnicmp(image->Buffer, L"llama-server", 12)) return "llama-server";
    if (n >= 13 && !_wcsnicmp(image->Buffer, L"lawoss-server", 13)) return "lawoss-server";
    if (n == 8 && !_wcsnicmp(image->Buffer, L"node.exe", 8)) return "node.exe";
    return "app";
}

typedef struct { DWORD assigned, count; ULONG_PTR ids[4096]; } Members;

// The app shares stderr with this helper. Return only closed, numeric diagnostics
// on the private command pipe. Never close the kill-on-close job on a read error.
static BOOL failedFrame(const char *stage, ULONG code, ULONG actual, ULONG limit) {
    printf("!%s\t%lu\t%lu\t%lu\n", stage, code, actual, limit);
    return FALSE;
}

static BOOL jobMembers(HANDLE job, Members *out, const char *stage) {
    if (!QueryInformationJobObject(job, JobObjectBasicProcessIdList, out, (DWORD)sizeof(*out), NULL))
        return failedFrame(stage, GetLastError(), 0, (ULONG)_countof(out->ids));
    // A successful query may count a process that exits before its PID is
    // listed. Only a bounded, nonempty list can support a partial reading.
    if (out->count > out->assigned || out->assigned > _countof(out->ids) || (!out->count && out->assigned))
        return failedFrame(stage, ERROR_INVALID_DATA, out->count, out->assigned);
    return TRUE;
}

static BOOL snapshot(HANDLE job) {
    static Members members, after;
    if (!jobMembers(job, &members, "job-before")) return FALSE;
    if (!members.count) return TRUE;
    // Give Windows the full bounded buffer in one call. Process/thread churn can
    // invalidate a size probe before the next call. Static storage is reused.
    static union { Process alignment; BYTE bytes[64 * 1024 * 1024]; } table;
    ULONG used = 0;
    const ULONG capacity = (ULONG)sizeof(table.bytes);
    NTSTATUS status = NtQuerySystemInformation(SystemProcessInformation, table.bytes, capacity, &used);
    if (status) return failedFrame("process-table", (ULONG)status, used, capacity);
    if (used > capacity || used < sizeof(Process))
        return failedFrame("table-length", ERROR_INVALID_DATA, used, capacity);
    // A worker can start while Windows collects the process table. Include
    // both membership lists without counting a PID twice. If a member is
    // absent from the table, keep the reading as a lower bound.
    if (!jobMembers(job, &after, "job-after")) return FALSE;
    const DWORD beforeCount = members.count;
    for (DWORD i = 0; i < after.count; i++) {
        DWORD j = 0;
        while (j < members.count && members.ids[j] != after.ids[i]) j++;
        if (j != members.count) continue;
        if (members.count >= _countof(members.ids))
            return failedFrame("member-limit", ERROR_MORE_DATA, members.count, (ULONG)_countof(members.ids));
        members.ids[members.count++] = after.ids[i];
    }
    ULONG offset = 0;
    for (;;) {
        const Process *p = (const Process *)(table.bytes + offset);
        for (DWORD i = 0; p->pid && i < members.count; i++) {
            if (p->pid != members.ids[i]) continue;
            if (p->workingSetPrivateSize < 0)
                return failedFrame("private-size", ERROR_INVALID_DATA, i, members.count);
            const char *marker = role(job, (DWORD)p->pid);
            printf("%lu\t%lu\t%lld\t%s%s%s\n", (DWORD)p->pid, (DWORD)p->ppid,
                   p->workingSetPrivateSize, imageName(&p->image), *marker ? " " : "", marker);
            members.ids[i] = 0;
            break;
        }
        if (!p->next) break;
        if (p->next < sizeof(Process) || p->next > used - offset - sizeof(Process))
            return failedFrame("table-offset", ERROR_INVALID_DATA, p->next, used - offset);
        offset += p->next;
    }
    for (DWORD i = 0; i < members.count; i++)
        if (members.ids[i]) printf("%lu\t0\t0\tunknown\n", (DWORD)members.ids[i]);
    // Even when the union happens to cover both assigned counts we cannot
    // know the identity of an omitted process. Preserve both counts.
    if (beforeCount != members.assigned || after.count != after.assigned)
        printf("~job\t%lu\t%lu\t%lu\t%lu\n", beforeCount, members.assigned, after.count, after.assigned);
    return TRUE;
}

static BOOL CALLBACK closeWindow(HWND window, LPARAM root) {
    DWORD pid;
    if (GetWindowThreadProcessId(window, &pid) && pid == (DWORD)root && IsWindowVisible(window))
        PostMessageW(window, WM_CLOSE, 0, 0);
    return TRUE;
}

static int serve(HANDLE job, PROCESS_INFORMATION *app) {
    DWORD exitCode = 0;
    if (ResumeThread(app->hThread) == (DWORD)-1) return 1;
    CloseHandle(app->hThread);
    app->hThread = NULL;
    printf("%lu\n", app->dwProcessId);
    if (fflush(stdout)) return 1;
    for (;;) {
        int request = getchar();
        if (request == EOF) return 0;
        if (request == '?') {
            // A failed frame still ends at the blank line. The caller rejects
            // this run and can still close the application normally.
            (void)snapshot(job);
            puts("");
        } else if (request == 'e') {
            if (app->hProcess && WaitForSingleObject(app->hProcess, 0) == WAIT_OBJECT_0) {
                if (!GetExitCodeProcess(app->hProcess, &exitCode)) return 1;
                CloseHandle(app->hProcess);
                app->hProcess = NULL;
            }
            if (app->hProcess) puts("running");
            else printf("%lu\n", exitCode);
        } else if (request == 'q') {
            if (app->hProcess && WaitForSingleObject(app->hProcess, 0) == WAIT_TIMEOUT)
                EnumWindows(closeWindow, (LPARAM)app->dwProcessId);
        } else return 2;
        if (fflush(stdout)) return 1;
    }
}

int wmain(int argc, WCHAR **argv) {
    if (argc != 2) return 2;
    HANDLE job = CreateJobObjectW(NULL, NULL);
    if (!job) return 1;
    PROCESS_INFORMATION app;
    int result = 1;
    if (launch(job, argv[1], &app)) {
        result = serve(job, &app);
        if (app.hThread) CloseHandle(app.hThread);
        if (app.hProcess) CloseHandle(app.hProcess);
    }
    if (result) fprintf(stderr, "Windows footprint helper failed (error %lu)\n", GetLastError());
    CloseHandle(job);
    return result;
}
