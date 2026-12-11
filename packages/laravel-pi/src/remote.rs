//! Running scripts on the Pi over SSH.
//!
//! With laravel-pi's own key (`~/.ssh/laravel-pi`, made by `pi:setup`), every
//! SSH call uses only that key. An SSH agent, such as 1Password's, then never
//! asks to approve a deploy.

use std::path::PathBuf;

use laravel::process::{OutputKind, Process};

/// Quote a value for a POSIX shell.
pub fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', r"'\''"))
}

/// Where laravel-pi's own SSH key lives: `~/.ssh/laravel-pi`.
pub fn key_path() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".ssh").join("laravel-pi"))
}

/// SSH options that log in with laravel-pi's key only, and skip the agent.
/// Empty when the key does not exist yet.
pub fn ssh_options() -> Vec<String> {
    match key_path().filter(|key| key.is_file()) {
        Some(key) => vec![
            "-i".to_owned(),
            key.to_string_lossy().into_owned(),
            "-o".to_owned(),
            "IdentitiesOnly=yes".to_owned(),
            "-o".to_owned(),
            "IdentityAgent=none".to_owned(),
        ],
        None => Vec::new(),
    }
}

/// Make laravel-pi's key if it is missing, and return its path.
pub fn ensure_key() -> laravel::Result<PathBuf> {
    let key = key_path().ok_or_else(|| laravel::Error::msg("HOME is not set"))?;
    if key.is_file() {
        return Ok(key);
    }
    if let Some(dir) = key.parent() {
        std::fs::create_dir_all(dir)
            .map_err(|e| laravel::Error::msg(format!("could not create {}: {e}", dir.display())))?;
    }
    let ok = std::process::Command::new("ssh-keygen")
        .args(["-q", "-t", "ed25519", "-N", "", "-C", "laravel-pi", "-f"])
        .arg(&key)
        .status()
        .is_ok_and(|s| s.success());
    if !ok {
        return Err(laravel::Error::msg(format!(
            "could not make the SSH key {}. Check that ssh-keygen is installed",
            key.display()
        )));
    }
    Ok(key)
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
        let mut args = vec!["ssh".to_owned()];
        args.extend(ssh_options());
        args.extend(
            [
                "-o",
                "BatchMode=yes",
                "-o",
                "ConnectTimeout=10",
                &self.host,
                "bash",
                "-s",
            ]
            .map(str::to_owned),
        );
        Process::new(args).input(script.to_owned())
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
        let mut ssh = vec!["ssh".to_owned()];
        ssh.extend(ssh_options().iter().map(|option| quote(option)));
        ssh.extend(["-o".to_owned(), "BatchMode=yes".to_owned()]);
        let ssh = ssh.join(" ");
        let mut args = vec!["rsync", "-az", "-e", ssh.as_str()];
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
            "cannot reach {host} over SSH ({stderr}). Run `laravel pi:find` to find the Pi, set PI_HOST in .env, and run `laravel pi:setup --host {host}` to set up key login."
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
