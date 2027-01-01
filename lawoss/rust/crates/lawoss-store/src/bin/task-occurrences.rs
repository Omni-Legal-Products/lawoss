//! `task-occurrences <runtime.sqlite> <projectId> <projectName> <from> <to>`: the task part of
//! `calendarOccurrences`, sorted like Node, or `"defer"` (parity/task-occurrences.ts).
use lawoss_core::jsonc::{json_stringify, JsValue};
use lawoss_store::tasks::{dated_tasks, sort_by_start, task_occurrences};

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let db =
        rusqlite::Connection::open_with_flags(&a[0], rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .expect("runtime.sqlite");
    let tasks = dated_tasks(&db, &a[1]).expect("tasks");
    let out = task_occurrences(&tasks, &a[1], &a[2], &a[3], &a[4]).and_then(|mut items| {
        sort_by_start(&mut items)?;
        Some(items)
    });
    match out {
        Some(items) => println!("{}", json_stringify(&JsValue::Array(items))),
        None => println!("\"defer\""),
    }
}
