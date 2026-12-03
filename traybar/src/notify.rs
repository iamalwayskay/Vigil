//! A failed focus start is reported as a desktop notification, where the old
//! Electron tray showed a warning dialog.

pub const TITLE: &str = "Focus did not start";

pub fn focus_failure_command(message: &str) -> Vec<String> {
    let body = if message.is_empty() { "Focus did not start." } else { message };
    ["/usr/bin/notify-send", "--app-name=Vigil", "--urgency=normal", TITLE, body]
        .map(str::to_owned)
        .into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn focus_failure_uses_notify_send_with_the_dialog_text() {
        assert_eq!(focus_failure_command("unknown profile: x"),
            ["/usr/bin/notify-send", "--app-name=Vigil", "--urgency=normal", TITLE, "unknown profile: x"]);
        // An empty reason keeps the Electron fallback text.
        assert_eq!(focus_failure_command("").last().unwrap(), "Focus did not start.");
    }
}
