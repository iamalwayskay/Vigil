//! Vigil tray: the always-on, window-less part of the Vigil desktop shell.
//!
//! Everything a person can see or trigger from the tray lives here as plain
//! data and functions, so it is tested without a session bus. `main.rs` only
//! wires these to `ksni`, inotify and child processes.
#![forbid(unsafe_code)]

pub mod capture;
pub mod config;
pub mod control;
pub mod guard;
pub mod http;
pub mod intervention;
pub mod launch;
pub mod menu;
pub mod notify;
pub mod paths;
pub mod status;
