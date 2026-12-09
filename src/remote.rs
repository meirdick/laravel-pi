//! Running scripts on the Pi over SSH.

use laravel::process::{OutputKind, Process};

/// Quote a value for a POSIX shell.
pub fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', r"'\''"))
}

/// An SSH target, such as `pi@raspberrypi.local`.
#[derive(Debug, Clone)]
pub struct Remote {
    pub host: String,
}

impl Remote {
    pub fn new(host: impl Into<String>) -> Self {
        Self { host: host.into() }
    }

    fn ssh(&self, script: &str) -> Process {
        Process::new([
            "ssh",
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=10",
            self.host.as_str(),
            "bash",
            "-s",
        ])
        .input(script.to_owned())
    }

    /// Run a bash script on the Pi and return its standard output.
    pub async fn output(&self, script: &str) -> laravel::Result<String> {
        let result = self.ssh(script).run().await?;
        if result.failed() {
            return Err(laravel::Error::msg(unreachable_or(
                &self.host,
                &result.error_output(),
            )));
        }
        Ok(result.output().into_owned())
    }

    /// Run a bash script on the Pi and show its output as it arrives.
    pub async fn stream(&self, script: &str) -> laravel::Result<()> {
        let result = self
            .ssh(script)
            .forever()
            .on_output(|output| match output.kind() {
                OutputKind::Stdout => print!("{}", output.text()),
                OutputKind::Stderr => eprint!("{}", output.text()),
            })
            .run()
            .await?;
        if result.failed() {
            return Err(laravel::Error::msg(unreachable_or(
                &self.host,
                &result.error_output(),
            )));
        }
        Ok(())
    }

    /// `true` when SSH to the Pi works without a password prompt.
    pub async fn reachable(&self) -> bool {
        self.output("true").await.is_ok()
    }

    /// Copy local paths to the Pi with rsync.
    pub async fn sync(&self, from: &str, to: &str, delete: bool) -> laravel::Result<()> {
        let target = format!("{}:{}", self.host, to);
        let mut args = vec!["rsync", "-az", "-e", "ssh -o BatchMode=yes"];
        if delete {
            args.push("--delete");
        }
        args.extend([from, target.as_str()]);
        Process::new(args)
            .forever()
            .run()
            .await?
            .ensure_successful()?;
        Ok(())
    }
}

fn unreachable_or(host: &str, stderr: &str) -> String {
    let stderr = stderr.trim();
    if stderr.contains("Could not resolve")
        || stderr.contains("timed out")
        || stderr.contains("No route")
        || stderr.contains("Connection refused")
        || stderr.contains("Permission denied")
    {
        format!(
            "cannot reach {host} over SSH ({stderr}). Run `laravel pi:find` to find the Pi, set PI_HOST in .env, and check that `ssh {host}` works without a password (ssh-copy-id {host})."
        )
    } else {
        format!("the command on {host} failed: {stderr}")
    }
}

#[cfg(test)]
mod tests {
    use super::quote;

    #[test]
    fn quotes_spaces_and_quotes() {
        assert_eq!(quote("Garden Guest "), "'Garden Guest '");
        assert_eq!(quote("it's"), r"'it'\''s'");
    }
}
