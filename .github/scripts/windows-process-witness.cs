using System;
using System.ComponentModel;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32.SafeHandles;

// Runner-only probe: no WMI, shell, environment inspection or process command lines.
// All process handles are query-only (plus SYNCHRONIZE to reject exited identities).
internal static class WindowsProcessWitness
{
    private const uint QueryAndSynchronize = 0x00101000;
    private const uint TokenQuery = 0x0008;
    private const uint SnapProcess = 0x00000002;
    private const int EndOfSnapshot = 18;
    private const int InvalidParameter = 87;
    private const uint WaitObject = 0;
    private const uint WaitTimeout = 258;
    private const int NormalQuitTimeoutMs = 15000;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessEntry
    {
        public uint Size, Usage, Pid;
        public UIntPtr Heap;
        public uint Module, Threads, Parent;
        public int Priority;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string ExecutableName;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeWaitHandle OpenProcess(uint access, bool inherit, uint pid);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(SafeWaitHandle process, uint milliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetProcessTimes(SafeWaitHandle process, out long created, out long exited, out long kernel, out long user);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(SafeWaitHandle process, out uint code);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool ProcessIdToSessionId(uint pid, out uint session);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool QueryFullProcessImageNameW(SafeWaitHandle process, uint flags, StringBuilder path, ref uint length);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(SafeWaitHandle process, uint access, out SafeWaitHandle token);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeWaitHandle CreateToolhelp32Snapshot(uint flags, uint pid);

    [DllImport("kernel32.dll", SetLastError = true, ExactSpelling = true)]
    private static extern bool Process32FirstW(SafeWaitHandle snapshot, ref ProcessEntry item);

    [DllImport("kernel32.dll", SetLastError = true, ExactSpelling = true)]
    private static extern bool Process32NextW(SafeWaitHandle snapshot, ref ProcessEntry item);

    private static uint? FindParent(uint pid)
    {
        using (var snapshot = CreateToolhelp32Snapshot(SnapProcess, 0))
        {
            if (snapshot.IsInvalid) throw new Win32Exception();
            var entry = new ProcessEntry { Size = (uint)Marshal.SizeOf(typeof(ProcessEntry)) };
            for (var more = Process32FirstW(snapshot, ref entry); more; more = Process32NextW(snapshot, ref entry))
                if (entry.Pid == pid) return entry.Parent;
            var error = Marshal.GetLastWin32Error();
            if (error != EndOfSnapshot) throw new Win32Exception(error);
            return null;
        }
    }

    private static bool HasExited(SafeWaitHandle process)
    {
        var result = WaitForSingleObject(process, 0);
        if (result == WaitObject) return true;
        if (result == WaitTimeout) return false;
        throw new Win32Exception();
    }

    private static string Phase(string phase)
    {
        Console.Error.WriteLine("WINDOWS_PROBE_PROGRESS " + phase);
        return phase;
    }

    private static int Main(string[] args)
    {
        uint pid;
        long expectedBirth = 0;
        if (args.Length < 2 || !UInt32.TryParse(args[0], NumberStyles.None, CultureInfo.InvariantCulture, out pid) || pid == 0) return 2;
        var mode = args[1];
        if (mode == "wait")
        {
            if (args.Length != 3 || !Int64.TryParse(args[2], NumberStyles.None, CultureInfo.InvariantCulture, out expectedBirth) || expectedBirth <= 0) return 2;
        }
        else if (args.Length != 2 || (mode != "identity" && mode != "birth")) return 2;
        var phase = Phase("open-process");
        try
        {
            using (var process = OpenProcess(QueryAndSynchronize, false, pid))
            {
                if (process.IsInvalid)
                {
                    var error = Marshal.GetLastWin32Error();
                    // Do not treat access denied, an unobservable snapshot, or PID reuse as absence.
                    if (error == InvalidParameter && !FindParent(pid).HasValue)
                    {
                        Console.WriteLine("absent");
                        return 0;
                    }
                    throw new Win32Exception(error);
                }
                phase = Phase("birth");
                if (HasExited(process)) { Console.WriteLine("absent"); return 0; }
                long born, exited, kernel, user;
                if (!GetProcessTimes(process, out born, out exited, out kernel, out user)) throw new Win32Exception();
                if (born <= 0) throw new InvalidOperationException();
                if (mode == "wait")
                {
                    // A numeric PID is not sufficient: keep this exact process object open
                    // across the caller's quit request and the final exit-code read.
                    phase = Phase("wait-identity");
                    if (born != expectedBirth || HasExited(process)) throw new InvalidOperationException();
                    Console.WriteLine("ready {0} {1}", pid, born);
                    Console.Out.Flush();
                    phase = Phase("wait-exit");
                    var wait = WaitForSingleObject(process, NormalQuitTimeoutMs);
                    if (wait == WaitTimeout) throw new Win32Exception((int)WaitTimeout);
                    if (wait != WaitObject) throw new Win32Exception();
                    phase = Phase("exit-code");
                    uint code;
                    if (!GetExitCodeProcess(process, out code)) throw new Win32Exception();
                    Console.WriteLine("exited {0}", code);
                    return 0;
                }
                if (mode == "birth")
                {
                    if (HasExited(process)) Console.WriteLine("absent");
                    else Console.WriteLine("birth {0} {1}", pid, born);
                    return 0;
                }

                phase = Phase("parent");
                var parent = FindParent(pid);
                if (!parent.HasValue) throw new InvalidOperationException();
                phase = Phase("session");
                uint session;
                if (!ProcessIdToSessionId(pid, out session)) throw new Win32Exception();
                phase = Phase("owner");
                SafeWaitHandle accessToken;
                if (!OpenProcessToken(process, TokenQuery, out accessToken)) throw new Win32Exception();
                string sid;
                using (accessToken)
                using (var owner = new WindowsIdentity(accessToken.DangerousGetHandle())) sid = owner.User.Value;
                phase = Phase("image");
                var path = new StringBuilder(32768);
                uint size = (uint)path.Capacity;
                if (!QueryFullProcessImageNameW(process, 0, path, ref size)) throw new Win32Exception();
                // All facts must describe the one process held open above, not a reused PID.
                if (HasExited(process)) { Console.WriteLine("absent"); return 0; }
                Console.WriteLine("identity {0} {1} {2} {3} {4} {5}", pid, born, parent.Value, session,
                    sid, Convert.ToBase64String(Encoding.UTF8.GetBytes(path.ToString())));
                return 0;
            }
        }
        catch (Exception error)
        {
            var win32 = error as Win32Exception;
            Console.WriteLine("failed {0} {1}", phase, win32 == null ? error.HResult : win32.NativeErrorCode);
            return 0;
        }
    }
}
