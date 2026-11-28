//! Read-only startup classification; opt-in IPC exposes only prompt hints.
//! No credentials, KDF, decryption, file writes, or automatic reconciliation.
//! Header/journal identity is untrusted: these results guide prompts only.
//! The coordinator must authenticate and complete a transaction before edits.
use std::{
  fs::{self, File},
  io::{self, Read},
  path::Path,
};

use crate::{
  vault_file::{self, Envelope, Protection},
  vault_journal::{self, Identity, Operation, Phase},
  vault_transaction,
};

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Error {
  Io,
  Envelope(vault_file::Error),
  Journal(vault_journal::Error),
  IdentityMismatch,
  ReconciliationFailed,
  MissingVault,
  SourceChanged,
  LegacyUpgradeRequired,
  LegacyRecoveryRequired,
  LegacyExportRequired,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Backend {
  FileV1,
}

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Lifecycle {
  /// Only explicit creation may proceed. Never inferred from missing active data.
  New,
  TransactionPending,
  Active,
  Deleting,
  Deleted,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Metadata {
  pub(crate) lifecycle: Lifecycle,
  pub(crate) backend: Option<Backend>,
  pub(crate) identity_hint: Option<Identity>,
  pub(crate) operation: Option<Operation>,
  pub(crate) phase: Option<Phase>,
}

// No "unlocked" or "credential unavailable" inference here: those facts belong
// to the authenticated runtime/credential adapter, not filesystem inspection.
impl Metadata {
  fn new(lifecycle: Lifecycle, backend: Option<Backend>, identity_hint: Option<Identity>) -> Self {
    Self {
      lifecycle,
      backend,
      identity_hint,
      operation: None,
      phase: None,
    }
  }
}

fn open_regular(path: &Path) -> Result<Option<File>, Error> {
  match fs::symlink_metadata(path) {
    Ok(metadata) if metadata.is_file() => {}
    Ok(_) => return Err(Error::ReconciliationFailed),
    Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
    Err(_) => return Err(Error::Io),
  }
  // The vault mutex serializes app writes; local filesystem replacement races
  // are not an authentication boundary. Authenticated open rechecks identity.
  File::open(path).map(Some).map_err(|_| Error::Io)
}

fn identity_hint(path: &Path) -> Result<Option<Identity>, Error> {
  let Some(mut file) = open_regular(path)? else {
    return Ok(None);
  };
  let length = file.metadata().map_err(|_| Error::Io)?.len();
  let (protection, vault_id, key_generation) =
    Envelope::inspect(&mut file, length).map_err(Error::Envelope)?;
  Ok(Some(Identity {
    vault_id,
    key_generation,
    credential: protection == Protection::Credential,
  }))
}

fn require_fingerprint(path: &Path, expected: Option<[u8; 32]>) -> Result<(), Error> {
  let expected = expected.ok_or(Error::ReconciliationFailed)?;
  if vault_transaction::fingerprint(path).map_err(fingerprint_error)? != expected {
    return Err(Error::SourceChanged);
  }
  Ok(())
}

fn fingerprint_error(error: vault_transaction::Error) -> Error {
  match error {
    vault_transaction::Error::SourceChanged => Error::SourceChanged,
    vault_transaction::Error::Io => Error::Io,
    // A directory/symlink is an inconsistent artifact, not changed contents.
    _ => Error::ReconciliationFailed,
  }
}

pub(crate) const PREVIOUS_VAULT_SOURCE: &str = "vault.stronghold";
const PREVIOUS_VAULT_RETIRED: &str = "vault.stronghold.retired";

// These names guard against creating a new vault over an older installation
// and remain in the explicit deletion inventory.
pub(crate) const PREVIOUS_VAULT_FILES: &[&str] = &[
  PREVIOUS_VAULT_SOURCE,
  PREVIOUS_VAULT_RETIRED,
  "vault.stronghold.backup",
  "vault.stronghold.v2-backup",
  "vault.stronghold.migrating",
  "vault.stronghold.password-migrating",
  "vault-migration.stronghold",
  "vault-migration.stronghold.migrating",
  "vault-migration.stronghold.v2-backup",
  "vault-migration.stronghold.backup",
  "vault-migration.stronghold.password-migrating",
];

fn legacy_snapshot_guidance(mut file: File) -> Error {
  let mut header = [0; 7];
  match file.read_exact(&mut header) {
    Ok(()) if matches!(&header, b"PARTI\x02\x00" | b"PARTI\x03\x00") => {
      Error::LegacyUpgradeRequired
    }
    Ok(()) => Error::LegacyRecoveryRequired,
    Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => Error::LegacyRecoveryRequired,
    Err(_) => Error::Io,
  }
}

pub(crate) fn inspect(directory: &Path) -> Result<Metadata, Error> {
  let journal = vault_journal::read(directory).map_err(Error::Journal)?;
  // Deletion denies access even if old files are corrupt or still present.
  // Deleted does not certify cleanup; explicit create checks residual files/keys.
  if let Some(journal) = journal
    .as_ref()
    .filter(|j| j.operation == Operation::Delete)
  {
    return Ok(Metadata {
      lifecycle: if journal.phase == Phase::Deleted {
        Lifecycle::Deleted
      } else {
        Lifecycle::Deleting
      },
      backend: None,
      identity_hint: None,
      operation: Some(journal.operation),
      phase: Some(journal.phase),
    });
  }
  // Completed migration journals are the identity record for existing vaults.
  // Incomplete migrations still require the compatible application.
  if let Some(journal) = journal
    .as_ref()
    .filter(|j| j.operation == Operation::Migrate && j.phase != Phase::Completed)
  {
    let mut source = open_regular(&directory.join(PREVIOUS_VAULT_SOURCE))?;
    if source.is_none() && matches!(journal.phase, Phase::RetireIntent | Phase::Retired) {
      source = open_regular(&directory.join(PREVIOUS_VAULT_RETIRED))?;
    }
    return Err(source.map_or(Error::LegacyRecoveryRequired, legacy_snapshot_guidance));
  }
  let active = identity_hint(&directory.join("vault.tauthy"))?;
  let Some(journal) = journal else {
    // A valid file with no local identity record is not a new vault. Do not
    // auto-adopt it or import it implicitly; explicit recovery is required.
    if active.is_some() {
      return Err(Error::ReconciliationFailed);
    }
    if let Some(file) = open_regular(&directory.join(PREVIOUS_VAULT_SOURCE))? {
      return Err(legacy_snapshot_guidance(file));
    }
    for name in PREVIOUS_VAULT_FILES
      .iter()
      .filter(|name| **name != PREVIOUS_VAULT_SOURCE)
    {
      if open_regular(&directory.join(name))?.is_some() {
        return Err(Error::LegacyRecoveryRequired);
      }
    }
    for name in ["vault.pending.tauthy", "vault.rollback.tauthy"] {
      if open_regular(&directory.join(name))?.is_some() {
        return Err(Error::ReconciliationFailed);
      }
    }
    return Ok(Metadata::new(Lifecycle::New, None, None));
  };
  journal
    .startup_gate(active.as_ref())
    .map_err(|error| match error {
      vault_journal::Error::IdentityMismatch => Error::IdentityMismatch,
      vault_journal::Error::MissingVault => Error::MissingVault,
      vault_journal::Error::ReconciliationFailed => Error::ReconciliationFailed,
      other => Error::Journal(other),
    })?;
  // A change always starts from an incumbent active file. A rollback copy is
  // recovery material, not an alternate active vault, even in early phases.
  if active.is_none() && matches!(journal.operation, Operation::Rotate | Operation::Replace) {
    return Err(Error::MissingVault);
  }
  if matches!(journal.operation, Operation::Rotate | Operation::Replace)
    && matches!(
      journal.phase,
      Phase::Prepared
        | Phase::CredentialStageIntent
        | Phase::CredentialVerified
        | Phase::FilePrepareIntent
    )
  {
    require_fingerprint(&directory.join("vault.tauthy"), journal.source_fingerprint)?;
  }
  if active.is_some()
    && journal.operation == Operation::Create
    && matches!(
      journal.phase,
      Phase::Prepared
        | Phase::CredentialStageIntent
        | Phase::CredentialVerified
        | Phase::FilePrepareIntent
    )
  {
    return Err(Error::ReconciliationFailed);
  }

  let staged = if journal.phase == Phase::Completed {
    // Cleanup of a damaged stray staged file belongs to the coordinator's
    // StagedCleanupFailed recovery, never active-vault corruption at startup.
    None
  } else {
    identity_hint(&directory.join("vault.pending.tauthy"))?
  };
  if staged
    .as_ref()
    .is_some_and(|id| Some(id) != journal.target.as_ref())
  {
    return Err(Error::IdentityMismatch);
  }
  if journal.phase == Phase::InstallIntent && active.is_none() && staged.is_none() {
    return Err(Error::MissingVault);
  }
  let (lifecycle, backend, hint) = if journal.phase == Phase::Completed {
    (Lifecycle::Active, Some(Backend::FileV1), active)
  } else {
    // During rotation the active source's protection wins over the target's:
    // ask for the password needed for the artifact actually present.
    (
      Lifecycle::TransactionPending,
      active.as_ref().or(staged.as_ref()).map(|_| Backend::FileV1),
      active.or(staged).or(journal.target.clone()),
    )
  };
  Ok(Metadata {
    lifecycle,
    backend,
    identity_hint: hint,
    operation: Some(journal.operation),
    phase: Some(journal.phase),
  })
}

#[cfg(test)]
#[path = "vault_metadata_tests.rs"]
mod tests;
