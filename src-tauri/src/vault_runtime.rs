//! Authenticated file-vault session and atomic ordinary saves. A single managed
//! instance must own a directory (plus app single-instance protection).
//! The mutex spans inspection, authentication, coordinator effects and saves.
use std::{
  fs::File,
  io::Write,
  path::{Path, PathBuf},
  sync::Mutex,
};

use crate::{
  vault_file::{store_key_for, Envelope, Records, Vault},
  vault_fs,
  vault_journal::{self, Identity, Operation, Phase},
  vault_metadata::{self, Lifecycle, Metadata},
  vault_transaction::{self, Coordinator, Credentials},
};
use zeroize::Zeroizing;

type TxError = vault_transaction::Error;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Error {
  Locked,
  StateUnavailable,
  CreationRequired,
  Metadata(vault_metadata::Error),
  Transaction(TxError),
}

pub(crate) enum BatchError {
  Vault(Error),
  Operation(String),
}
impl From<Error> for BatchError {
  fn from(error: Error) -> Self {
    Self::Vault(error)
  }
}
impl From<TxError> for Error {
  fn from(value: TxError) -> Self {
    Self::Transaction(value)
  }
}
impl From<crate::vault_file::Error> for Error {
  fn from(value: crate::vault_file::Error) -> Self {
    TxError::Envelope(value).into()
  }
}

pub(crate) struct Status {
  pub(crate) metadata: Metadata,
  pub(crate) locked: bool,
}

// No Debug/Clone: session owns a zeroizing DEK and plaintext record map.
struct Session {
  vault: Vault,
  fingerprint: [u8; 32],
}
#[derive(Default)]
struct State {
  session: Option<Session>,
}

pub(crate) struct Runtime {
  directory: PathBuf,
  state: Mutex<State>,
  on_session_revoked: Option<Box<dyn Fn() + Send + Sync>>,
}

/// A batch is committed as one encrypted payload, so accounts and sync config
/// cannot become a partly committed in-memory update. Unknown raw keys survive.
pub(crate) struct Update {
  pub(crate) name: Vec<u8>,
  pub(crate) value: Option<Zeroizing<Vec<u8>>>,
}

fn no_failure(_: &'static str) -> Result<(), TxError> {
  Ok(())
}
fn cleanup_error(directory: &Path, error: std::io::Error) -> Error {
  if error.kind() != std::io::ErrorKind::Unsupported {
    return TxError::ReconciliationFailed.into();
  }
  match vault_metadata::inspect(directory) {
    Err(vault_metadata::Error::LegacyUpgradeRequired) => {
      Error::Metadata(vault_metadata::Error::LegacyExportRequired)
    }
    Err(vault_metadata::Error::LegacyRecoveryRequired) => {
      Error::Metadata(vault_metadata::Error::LegacyRecoveryRequired)
    }
    _ => TxError::Journal(vault_journal::Error::Unsupported).into(),
  }
}

fn identity(vault: &Vault) -> Identity {
  let (vault_id, key_generation) = vault.identity();
  Identity {
    vault_id,
    key_generation,
    credential: vault.protection() == crate::vault_file::Protection::Credential,
  }
}

fn metadata(directory: &Path) -> Result<Metadata, Error> {
  vault_metadata::inspect(directory).map_err(Error::Metadata)
}

fn require_completed(directory: &Path, vault: &Vault) -> Result<(), Error> {
  let metadata = metadata(directory)?;
  if metadata.lifecycle != Lifecycle::Active || metadata.phase != Some(Phase::Completed) {
    return Err(TxError::ReconciliationFailed.into());
  }
  if metadata.identity_hint.as_ref() != Some(&identity(vault)) {
    return Err(TxError::IdentityMismatch.into());
  }
  Ok(())
}

fn open_with_key(path: &Path, expected: &Vault) -> Result<Session, Error> {
  let before = vault_transaction::fingerprint(path)?;
  let envelope = Envelope::read(File::open(path).map_err(|_| TxError::Io)?)?;
  if envelope.identity() != expected.identity() {
    return Err(TxError::IdentityMismatch.into());
  }
  let vault = envelope.unlock_data_key(*expected.credential_key())?;
  if vault_transaction::fingerprint(path)? != before {
    return Err(TxError::SourceChanged.into());
  }
  Ok(Session {
    vault,
    fingerprint: before,
  })
}

impl Runtime {
  /// Called by the dispatcher at startup under the same directory ownership as
  /// every other operation. Never adopts temporary bytes or changes a journal.
  pub(crate) fn cleanup_temporary_files(&self) -> Result<(), Error> {
    let _state = self.state.lock().map_err(|_| Error::StateUnavailable)?;
    vault_fs::cleanup_temporary_files(&self.directory)
      .map_err(|error| cleanup_error(&self.directory, error))
  }

  /// Directory creation/path selection remains the app's responsibility. No
  /// implicit vault creation, deletion, key lookup or directory sweep here.
  pub(crate) fn new(directory: PathBuf) -> Self {
    Self {
      directory,
      state: Mutex::new(State::default()),
      on_session_revoked: None,
    }
  }

  pub(crate) fn with_revocation_handler(
    mut self,
    handler: impl Fn() + Send + Sync + 'static,
  ) -> Self {
    self.on_session_revoked = Some(Box::new(handler));
    self
  }

  fn mutate_session<T, E: From<Error>>(
    &self,
    operation: impl FnOnce(&mut State) -> Result<T, E>,
  ) -> Result<T, E> {
    let mut state = self.state.lock().map_err(|_| Error::StateUnavailable)?;
    let was_unlocked = state.session.is_some();
    let result = operation(&mut state);
    let revoked = was_unlocked && state.session.is_none();
    drop(state);
    if let Some(handler) = self.on_session_revoked.as_ref().filter(|_| revoked) {
      handler();
    }
    result
  }

  pub(crate) fn status(&self) -> Result<Status, Error> {
    let state = self.state.lock().map_err(|_| Error::StateUnavailable)?;
    let metadata = metadata(&self.directory)?;
    let active_session = state.session.as_ref().is_some_and(|session| {
      metadata.lifecycle == Lifecycle::Active
        && metadata.phase == Some(Phase::Completed)
        && metadata.identity_hint.as_ref() == Some(&identity(&session.vault))
    });
    Ok(Status {
      locked: !active_session,
      metadata,
    })
  }

  pub(crate) fn lock(&self) -> Result<(), Error> {
    // Dropping the session clears the DEK and all raw values. Nothing persisted.
    let mut state = self.state.lock().map_err(|_| Error::StateUnavailable)?;
    state.session.take();
    Ok(())
  }

  pub(crate) fn create(
    &self,
    password: Option<&str>,
    credentials: &mut dyn Credentials,
  ) -> Result<(), Error> {
    let mut state = self.state.lock().map_err(|_| Error::StateUnavailable)?;
    state.session.take();
    if !matches!(
      metadata(&self.directory)?.lifecycle,
      Lifecycle::New | Lifecycle::Deleted
    ) {
      return Err(TxError::Conflict.into());
    }
    vault_fs::require_supported(&self.directory).map_err(|error| {
      if error.kind() == std::io::ErrorKind::Unsupported {
        TxError::Journal(vault_journal::Error::Unsupported)
      } else {
        TxError::Io
      }
    })?;
    let candidate = Vault::create(Records::default(), password)?;
    let mut hook = no_failure;
    let mut coordinator = Coordinator::new(&self.directory, credentials, &mut hook);
    coordinator.begin_create(&candidate)?;
    let vault = coordinator.resume(password)?;
    self.install_session(&mut state, vault)
  }

  pub(crate) fn unlock_current(
    &self,
    password: Option<&str>,
    target_password: Option<&str>,
    credentials: &mut dyn Credentials,
  ) -> Result<(), Error> {
    let mut state = self.state.lock().map_err(|_| Error::StateUnavailable)?;
    state.session.take();
    let metadata = metadata(&self.directory)?;
    match metadata.lifecycle {
      Lifecycle::New => return Err(Error::CreationRequired),
      Lifecycle::Deleting | Lifecycle::Deleted => return Err(TxError::ReconciliationFailed.into()),
      _ => {}
    }
    let mut hook = no_failure;
    let mut coordinator = Coordinator::new(&self.directory, credentials, &mut hook);
    let result = match metadata.operation {
      Some(Operation::Rotate | Operation::Replace) => {
        let target_password = if matches!(
          metadata.phase,
          Some(Phase::Completed | Phase::Activated | Phase::CleanupIntent)
        ) {
          target_password.or(password)
        } else {
          target_password
        };
        coordinator.resume_change(password, target_password)
      }
      Some(Operation::Create) => match coordinator.resume(password) {
        Err(TxError::NeedsPreparation) => {
          coordinator.resume_empty_create(password)?;
          coordinator.resume(password)
        }
        other => other,
      },
      Some(Operation::Migrate) => coordinator.resume(password),
      _ => return Err(TxError::ReconciliationFailed.into()),
    };
    self.install_session(&mut state, result?)
  }

  fn install_session(&self, state: &mut State, vault: Vault) -> Result<(), Error> {
    require_completed(&self.directory, &vault)?;
    let session = open_with_key(&self.directory.join("vault.tauthy"), &vault)?;
    if !session.vault.records.same_as(&vault.records) {
      return Err(TxError::RecordsChanged.into());
    }
    state.session = Some(session);
    Ok(())
  }

  pub(crate) fn get(&self, name: &[u8]) -> Result<Option<Vec<u8>>, Error> {
    let state = self.state.lock().map_err(|_| Error::StateUnavailable)?;
    let session = state.session.as_ref().ok_or(Error::Locked)?;
    require_completed(&self.directory, &session.vault)?;
    Ok(
      session
        .vault
        .records
        .get(&store_key_for(name))
        .map(|value| value.to_vec()),
    )
  }

  pub(crate) fn save(&self, updates: Vec<Update>) -> Result<(), Error> {
    self.save_with(updates, &mut no_failure)
  }

  fn save_with(
    &self,
    updates: Vec<Update>,
    checkpoint: &mut dyn FnMut(&'static str) -> Result<(), TxError>,
  ) -> Result<(), Error> {
    self.mutate_session(|state| self.save_locked(state, updates, checkpoint))
  }

  /// Sync holds this lock across reads, remote merge and its single local batch.
  /// Callback failures discard every queued write; no native credential access.
  pub(crate) fn with_record_batch<T>(
    &self,
    operation: impl FnOnce(&Records, &mut Vec<Update>) -> Result<T, String>,
  ) -> Result<T, BatchError> {
    self.mutate_session(|state| {
      let session = state.session.as_ref().ok_or(Error::Locked)?;
      require_completed(&self.directory, &session.vault)?;
      let mut updates = Vec::new();
      let result =
        operation(&session.vault.records, &mut updates).map_err(BatchError::Operation)?;
      if !updates.is_empty() {
        self.save_locked(state, updates, &mut no_failure)?;
      }
      Ok(result)
    })
  }

  fn save_locked(
    &self,
    state: &mut State,
    updates: Vec<Update>,
    checkpoint: &mut dyn FnMut(&'static str) -> Result<(), TxError>,
  ) -> Result<(), Error> {
    // Any failed save locks the session. In particular, a rename may have
    // succeeded before a later flush/verification failure: never retain stale
    // writable memory or claim the old in-memory data is authoritative.
    let session = state.session.take().ok_or(Error::Locked)?;
    require_completed(&self.directory, &session.vault)?;
    let active = self.directory.join("vault.tauthy");
    let before = open_with_key(&active, &session.vault)?;
    if before.fingerprint != session.fingerprint {
      return Err(TxError::SourceChanged.into());
    }
    if !before.vault.records.same_as(&session.vault.records) {
      return Err(TxError::RecordsChanged.into());
    }
    let mut records = session.vault.records.copy()?;
    for update in updates {
      let key = store_key_for(&update.name);
      if let Some(mut value) = update.value {
        records.insert(key, std::mem::take(&mut *value));
      } else {
        records.remove(&key);
      }
    }
    let candidate = session.vault.with_records(records)?;
    let bytes = candidate.seal()?;
    checkpoint("beforeSaveWrite")?;
    let mut temporary = vault_fs::temporary(&self.directory).map_err(|_| TxError::Io)?;
    temporary.write_all(&bytes).map_err(|_| TxError::Io)?;
    checkpoint("afterSaveWrite")?;
    checkpoint("beforeSaveFlush")?;
    temporary.as_file().sync_all().map_err(|_| TxError::Io)?;
    checkpoint("afterSaveFlush")?;
    checkpoint("beforeSaveVerify")?;
    let verified = open_with_key(temporary.path(), &candidate)?;
    if !verified.vault.records.same_as(&candidate.records) {
      return Err(TxError::RecordsChanged.into());
    }
    checkpoint("afterSaveVerify")?;
    checkpoint("beforeSaveReplace")?;
    require_completed(&self.directory, &session.vault)?;
    if vault_transaction::fingerprint(&active)? != session.fingerprint {
      return Err(TxError::SourceChanged.into());
    }
    vault_fs::persist(temporary, &active, true).map_err(|_| TxError::Io)?;
    checkpoint("afterSaveReplace")?;
    checkpoint("beforeSaveActiveVerify")?;
    let installed = open_with_key(&active, &candidate)?;
    if !installed.vault.records.same_as(&candidate.records) {
      return Err(TxError::RecordsChanged.into());
    }
    require_completed(&self.directory, &installed.vault)?;
    checkpoint("afterSaveActiveVerify")?;
    state.session = Some(installed);
    Ok(())
  }

  pub(crate) fn delete(
    &self,
    confirmed: bool,
    credentials: &mut dyn Credentials,
  ) -> Result<(), Error> {
    let mut state = self.state.lock().map_err(|_| Error::StateUnavailable)?;
    if !confirmed {
      return Err(TxError::ConfirmationRequired.into());
    }
    state.session.take();
    let mut hook = no_failure;
    let mut coordinator = Coordinator::new(&self.directory, credentials, &mut hook);
    coordinator.begin_delete(true)?;
    coordinator.resume_delete()?;
    Ok(())
  }

  fn authenticate_source(
    &self,
    session: &Session,
    password: Option<&str>,
    credentials: &mut dyn Credentials,
  ) -> Result<Vault, Error> {
    require_completed(&self.directory, &session.vault)?;
    let active = self.directory.join("vault.tauthy");
    if vault_transaction::fingerprint(&active)? != session.fingerprint {
      return Err(TxError::SourceChanged.into());
    }
    let envelope = Envelope::read(File::open(&active).map_err(|_| TxError::Io)?)?;
    if envelope.identity() != session.vault.identity() {
      return Err(TxError::IdentityMismatch.into());
    }
    let source = match envelope.protection() {
      crate::vault_file::Protection::Password => {
        envelope.unlock_password(password.ok_or(TxError::PendingUnlock)?)?
      }
      crate::vault_file::Protection::Credential => {
        let key = credentials
          .get(&identity(&session.vault))?
          .ok_or(TxError::CredentialMissing)?;
        envelope.unlock_credential(Some(*key))?
      }
    };
    if vault_transaction::fingerprint(&active)? != session.fingerprint {
      return Err(TxError::SourceChanged.into());
    }
    if !source.records.same_as(&session.vault.records) {
      return Err(TxError::RecordsChanged.into());
    }
    Ok(source)
  }

  /// Add/change/remove protection. None means a device credential, never an
  /// empty-password wrapper. UI must explain raw-copy invalidation before
  /// supplying confirmation. Re-authenticate before journaling any effects.
  pub(crate) fn change_password(
    &self,
    current_password: Option<&str>,
    new_password: Option<&str>,
    confirmed: bool,
    credentials: &mut dyn Credentials,
  ) -> Result<(), Error> {
    self.mutate_session(|state| {
      if !confirmed {
        return Err(TxError::ConfirmationRequired.into());
      }
      let session = state.session.take().ok_or(Error::Locked)?;
      let source = self.authenticate_source(&session, current_password, credentials)?;
      let target = source.rotate(new_password)?;
      let mut hook = no_failure;
      let mut coordinator = Coordinator::new(&self.directory, credentials, &mut hook);
      coordinator.begin_rotation(&source, &target)?;
      let vault = coordinator.resume_change(current_password, new_password)?;
      self.install_session(state, vault)
    })
  }

  /// Replaces the entire local vault, not an account merge. Foreign bytes must
  /// have been authenticated into a Vault first; unknown records (including sync
  /// configuration) are retained. Sync disposition is an explicit UI decision.
  pub(crate) fn import_foreign(
    &self,
    foreign: &Vault,
    current_password: Option<&str>,
    new_password: Option<&str>,
    confirmed: bool,
    credentials: &mut dyn Credentials,
  ) -> Result<(), Error> {
    let mut state = self.state.lock().map_err(|_| Error::StateUnavailable)?;
    if !confirmed {
      return Err(TxError::ConfirmationRequired.into());
    }
    let session = state.session.take().ok_or(Error::Locked)?;
    let source = self.authenticate_source(&session, current_password, credentials)?;
    let mut hook = no_failure;
    let mut coordinator = Coordinator::new(&self.directory, credentials, &mut hook);
    coordinator.begin_foreign_replacement(&source, foreign, new_password, true)?;
    let vault = coordinator.resume_change(current_password, new_password)?;
    self.install_session(&mut state, vault)
  }

  /// Explicit re-submission when replacement was interrupted before its target
  /// content became durable. Never rebuild a foreign target from local records.
  pub(crate) fn resume_foreign_import(
    &self,
    foreign: &Vault,
    current_password: Option<&str>,
    new_password: Option<&str>,
    confirmed: bool,
    credentials: &mut dyn Credentials,
  ) -> Result<(), Error> {
    let mut state = self.state.lock().map_err(|_| Error::StateUnavailable)?;
    if !confirmed {
      return Err(TxError::ConfirmationRequired.into());
    }
    state.session.take();
    let journal = vault_journal::read(&self.directory)
      .map_err(TxError::from)?
      .ok_or(TxError::ReconciliationFailed)?;
    if journal.operation != Operation::Replace
      || !matches!(
        journal.phase,
        Phase::Prepared
          | Phase::CredentialStageIntent
          | Phase::CredentialVerified
          | Phase::FilePrepareIntent
      )
    {
      return Err(TxError::ReconciliationFailed.into());
    }
    let source_id = journal
      .source_identity
      .as_ref()
      .ok_or(TxError::ReconciliationFailed)?;
    let path = self.directory.join("vault.tauthy");
    if Some(vault_transaction::fingerprint(&path)?) != journal.source_fingerprint {
      return Err(TxError::SourceChanged.into());
    }
    let envelope = Envelope::read(File::open(path).map_err(|_| TxError::Io)?)?;
    if envelope.identity() != (source_id.vault_id, source_id.key_generation)
      || (envelope.protection() == crate::vault_file::Protection::Credential)
        != source_id.credential
    {
      return Err(TxError::IdentityMismatch.into());
    }
    let source = if source_id.credential {
      let key = credentials
        .get(source_id)?
        .ok_or(TxError::CredentialMissing)?;
      envelope.unlock_credential(Some(*key))?
    } else {
      envelope.unlock_password(current_password.ok_or(TxError::PendingUnlock)?)?
    };
    let mut hook = no_failure;
    let mut coordinator = Coordinator::new(&self.directory, credentials, &mut hook);
    coordinator.prepare_foreign_replacement(&source, foreign, new_password, true)?;
    let vault = coordinator.resume_change(current_password, new_password)?;
    self.install_session(&mut state, vault)
  }
}

#[cfg(test)]
#[path = "vault_runtime_tests.rs"]
mod tests;
