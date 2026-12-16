//! Local configuration contract. No network listener, interpreter or plugin loader.
pub mod model;
pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
