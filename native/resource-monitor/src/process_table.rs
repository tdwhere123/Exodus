use super::{ErrorEvent, MAX_PROCESS_NAME_BYTES, PROTOCOL_VERSION, truncate_utf8, write_event};
use serde::Serialize;
use std::io::{self, Write};

#[derive(Debug, Serialize)]
pub(super) struct ProcessTableEntry {
    pid: u32,
    ppid: u32,
    name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProcessTableEvent<'a> {
    version: u32,
    #[serde(rename = "type")]
    event_type: &'static str,
    request_id: &'a str,
    processes: Vec<ProcessTableEntry>,
}

pub(super) fn write_response(
    writer: &mut impl Write,
    request_id: &str,
    result: Result<Vec<ProcessTableEntry>, String>,
) -> io::Result<()> {
    match result {
        Ok(processes) => write_event(
            writer,
            &ProcessTableEvent {
                version: PROTOCOL_VERSION,
                event_type: "processTable",
                request_id,
                processes,
            },
        ),
        Err(message) => write_event(
            writer,
            &ErrorEvent {
                version: PROTOCOL_VERSION,
                event_type: "error",
                code: "process-table-unavailable",
                message,
                recoverable: true,
                request_id: Some(request_id),
            },
        ),
    }
}

#[cfg(target_os = "linux")]
pub(super) fn collect() -> Result<Vec<ProcessTableEntry>, String> {
    read_proc(std::path::Path::new("/proc"))
}

// Terminal polling needs only one read of /proc/<pid>/stat per process.
#[cfg(target_os = "linux")]
fn read_proc(root: &std::path::Path) -> Result<Vec<ProcessTableEntry>, String> {
    use std::io::Read;

    let read_error = |error: io::Error| format!("Could not read the process table: {error}");
    let entries = std::fs::read_dir(root).map_err(read_error)?;
    let mut buffer = Vec::with_capacity(512);
    let mut processes = Vec::new();
    for entry in entries {
        let entry = entry.map_err(read_error)?;
        let name = entry.file_name();
        let Some(pid) = name.to_str().and_then(|value| value.parse::<u32>().ok()) else {
            continue;
        };
        buffer.clear();
        // A process can exit or become inaccessible after directory enumeration.
        if std::fs::File::open(entry.path().join("stat"))
            .and_then(|mut stat| stat.read_to_end(&mut buffer))
            .is_err()
        {
            continue;
        }
        if let Some((name, ppid)) = parse_proc_stat(&buffer) {
            processes.push(ProcessTableEntry { pid, ppid, name });
        }
    }
    processes.sort_by_key(|process| process.pid);
    Ok(processes)
}

#[cfg(not(target_os = "linux"))]
pub(super) fn collect() -> Result<Vec<ProcessTableEntry>, String> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

    // A separate System preserves snapshot CPU baselines.
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().without_tasks(),
    );
    let mut processes = system
        .processes()
        .iter()
        .filter_map(|(pid, process)| {
            let pid = pid.as_u32();
            if pid == 0 {
                return None;
            }
            Some(ProcessTableEntry {
                pid,
                ppid: process.parent().map(Pid::as_u32).unwrap_or(0),
                name: truncate_utf8(
                    process.name().to_string_lossy().into_owned(),
                    MAX_PROCESS_NAME_BYTES,
                ),
            })
        })
        .collect::<Vec<_>>();
    processes.sort_by_key(|process| process.pid);
    Ok(processes)
}

/// The name in `pid (comm) state ppid ...` can contain spaces and parentheses.
#[cfg(any(target_os = "linux", test))]
fn parse_proc_stat(stat: &[u8]) -> Option<(String, u32)> {
    let open = stat.iter().position(|&byte| byte == b'(')?;
    let close = stat.iter().rposition(|&byte| byte == b')')?;
    let name = stat.get(open + 1..close)?;
    let mut fields = stat.get(close + 1..)?.split(|&byte| byte == b' ');
    fields.next()?;
    fields.next()?;
    let ppid = std::str::from_utf8(fields.next()?).ok()?.parse().ok()?;
    let name = truncate_utf8(
        String::from_utf8_lossy(name).into_owned(),
        MAX_PROCESS_NAME_BYTES,
    );
    Some((name, ppid))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_proc_stat_names_with_spaces_and_parentheses() {
        assert_eq!(
            parse_proc_stat(b"4242 (tmux: server) S 1 4242 4242 0 -1 4194560 3101"),
            Some(("tmux: server".to_owned(), 1))
        );
        assert_eq!(
            parse_proc_stat(b"77 (a) b (c)) R 4242 77 77 34816 77 4194304"),
            Some(("a) b (c)".to_owned(), 4242))
        );
        assert_eq!(parse_proc_stat(b"77 (truncated"), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_process_table_reports_own_process_like_sysinfo() {
        use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

        let mut system = System::new();
        system.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().without_tasks(),
        );
        let own_pid = std::process::id();
        let table = collect().expect("process table");
        let own = table
            .iter()
            .find(|process| process.pid == own_pid)
            .expect("own process");
        let expected = system
            .process(Pid::from_u32(own_pid))
            .expect("sysinfo own process");
        assert_eq!(own.ppid, expected.parent().map(Pid::as_u32).unwrap_or(0));
        assert_eq!(own.name, expected.name().to_string_lossy());
        assert!(table.windows(2).all(|pair| pair[0].pid < pair[1].pid));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn unreadable_proc_root_writes_a_recoverable_error_for_the_request() {
        let executable = std::env::current_exe().expect("current executable");
        let mut wire = Vec::new();
        write_response(&mut wire, "process-request", read_proc(&executable)).expect("response");
        let event: serde_json::Value = serde_json::from_slice(&wire).expect("error frame");
        assert_eq!(event["type"], "error");
        assert_eq!(event["requestId"], "process-request");
        assert_eq!(event["code"], "process-table-unavailable");
        assert_eq!(event["recoverable"], true);
        assert!(event.get("processes").is_none());
    }
}
