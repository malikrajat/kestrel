//! Stable identifier newtypes used across the IPC boundary.

use serde::{Deserialize, Serialize};
use std::fmt;
use uuid::Uuid;

/// Identifier for a backend request; used to cancel or drop stale work.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct RequestId(String);

impl RequestId {
    /// Creates a fresh random request identifier.
    pub fn new() -> Self {
        Self(Uuid::new_v4().to_string())
    }

    /// Wraps an existing identifier (for example one supplied by the UI).
    pub fn from_string(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl Default for RequestId {
    fn default() -> Self {
        Self::new()
    }
}

impl fmt::Display for RequestId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// Opaque identifier for an entry inside a provider.
///
/// The UI must never assume this is an OS path; providers map it back to their
/// own item identity (path, archive member, search hit, drive, etc.).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ItemId(String);

impl ItemId {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for ItemId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_ids_are_unique_and_serialize_transparently() {
        let a = RequestId::new();
        let b = RequestId::new();
        assert_ne!(a, b);
        let json = serde_json::to_string(&a).unwrap();
        let round: RequestId = serde_json::from_str(&json).unwrap();
        assert_eq!(a, round);
    }

    #[test]
    fn item_id_round_trips() {
        let id = ItemId::new("local:C:/Users/Rajat");
        assert_eq!(id.as_str(), "local:C:/Users/Rajat");
        assert_eq!(id.to_string(), "local:C:/Users/Rajat");
    }
}
