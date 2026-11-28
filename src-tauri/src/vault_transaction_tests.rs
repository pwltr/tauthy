use super::*;
use std::collections::BTreeMap;

#[path = "vault_change_tests.rs"]
mod changes;

#[derive(Default)]
struct Keys {
  entries: BTreeMap<String, Zeroizing<[u8; 32]>>,
  denied: bool,
}
impl Credentials for Keys {
  fn remove(&mut self, identity: &Identity) -> Result<(), Error> {
    if self.denied {
      return Err(Error::CredentialUnavailable);
    }
    self
      .entries
      .remove(&identity.credential_selector(true).unwrap().1);
    Ok(())
  }
  fn get(&mut self, identity: &Identity) -> Result<Option<Zeroizing<[u8; 32]>>, Error> {
    if self.denied {
      return Err(Error::CredentialUnavailable);
    }
    Ok(
      self
        .entries
        .get(&identity.credential_selector(true).unwrap().1)
        .map(|key| Zeroizing::new(**key)),
    )
  }
  fn set(&mut self, identity: &Identity, key: &[u8; 32]) -> Result<(), Error> {
    if self.denied {
      return Err(Error::CredentialUnavailable);
    }
    let selector = identity.credential_selector(true).unwrap().1;
    if self.entries.contains_key(&selector) {
      return Err(Error::Conflict);
    }
    self.entries.insert(selector, Zeroizing::new(*key));
    Ok(())
  }
}

fn records() -> Records {
  let mut records = Records::default();
  records.insert(vec![13, 37], vec![0, 255, 1]);
  records.insert(b"empty".to_vec(), vec![]);
  records
}
fn no_failure(_: &'static str) -> Result<(), Error> {
  Ok(())
}

#[test]
fn create_installs_verified_private_vault_and_keeps_terminal_journal() {
  let directory = tempfile::tempdir().unwrap();
  let vault = Vault::create(records(), Some("test")).unwrap();
  let mut keys = Keys::default();
  let mut hook = no_failure;
  let mut coordinator = Coordinator::new(directory.path(), &mut keys, &mut hook);
  coordinator.begin_create(&vault).unwrap();
  let opened = coordinator.resume(Some("test")).unwrap();
  assert!(opened.records.same_as(&vault.records));
  assert!(!directory.path().join(STAGED).exists());
  assert_eq!(
    vault_journal::read(directory.path())
      .unwrap()
      .unwrap()
      .phase,
    Phase::Completed
  );
  #[cfg(unix)]
  {
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(
      fs::metadata(directory.path().join(ACTIVE))
        .unwrap()
        .permissions()
        .mode()
        & 0o777,
      0o600
    );
  }
}

#[test]
fn install_errors_distinguish_existing_files_from_io_failures() {
  assert_eq!(
    install_error(std::io::ErrorKind::AlreadyExists.into()),
    Error::Conflict
  );
  assert_eq!(
    install_error(std::io::ErrorKind::PermissionDenied.into()),
    Error::Io
  );
  assert_eq!(
    install_error(std::io::ErrorKind::Unsupported.into()),
    Error::Journal(vault_journal::Error::Unsupported)
  );
}

#[test]
fn create_fault_matrix_restarts_after_every_effect_in_both_modes() {
  for credential in [false, true] {
    let vault = Vault::create(records(), if credential { None } else { Some("test") }).unwrap();
    let baseline = tempfile::tempdir().unwrap();
    let mut keys = Keys::default();
    let mut points = Vec::new();
    {
      let mut hook = |point| {
        points.push(point);
        Ok(())
      };
      let mut coordinator = Coordinator::new(baseline.path(), &mut keys, &mut hook);
      coordinator.begin_create(&vault).unwrap();
      coordinator.resume(Some("test")).unwrap();
    }
    for fail_at in 0..points.len() {
      let directory = tempfile::tempdir().unwrap();
      let mut keys = Keys::default();
      let mut step = 0;
      let mut hook = |_| {
        let current = step;
        step += 1;
        if current == fail_at {
          Err(Error::Interrupted)
        } else {
          Ok(())
        }
      };
      {
        let mut coordinator = Coordinator::new(directory.path(), &mut keys, &mut hook);
        let result = coordinator
          .begin_create(&vault)
          .and_then(|_| coordinator.resume(Some("test")).map(|_| ()));
        assert_eq!(
          result,
          Err(Error::Interrupted),
          "mode {credential}, point {}",
          points[fail_at]
        );
      }
      let mut hook = no_failure;
      let mut coordinator = Coordinator::new(directory.path(), &mut keys, &mut hook);
      let journal = vault_journal::read(directory.path()).unwrap();
      if journal.is_none() {
        coordinator.begin_create(&vault).unwrap();
      } else if matches!(
        journal.unwrap().phase,
        Phase::Prepared
          | Phase::CredentialStageIntent
          | Phase::CredentialVerified
          | Phase::FilePrepareIntent
      ) {
        coordinator.prepare(&vault).unwrap();
      }
      let reopened = coordinator
        .resume(Some("test"))
        .unwrap_or_else(|error| panic!("mode {credential}, point {}: {error:?}", points[fail_at]));
      assert!(reopened.records.same_as(&vault.records));
      assert!(!directory.path().join(STAGED).exists());
      assert_eq!(
        vault_journal::read(directory.path())
          .unwrap()
          .unwrap()
          .phase,
        Phase::Completed
      );
    }
  }
}

#[test]
fn explicit_creation_supersedes_deleted_but_not_unfinished_or_unclean_deletion() {
  let directory = tempfile::tempdir().unwrap();
  let old = Vault::create(records(), None).unwrap();
  let source_identity = identity(&old);
  let mut journal = Journal {
    version: 1,
    transaction_id: [1; 16],
    operation: Operation::Delete,
    phase: Phase::DeleteIntent,
    source_fingerprint: None,
    source_identity: Some(source_identity.clone()),
    target: None,
    target_fingerprint: None,
    cleanup_identities: Vec::new(),
  };
  vault_journal::persist(directory.path(), &journal).unwrap();
  let new = Vault::create(Records::default(), None).unwrap();
  let mut keys = Keys::default();
  let mut hook = no_failure;
  assert_eq!(
    Coordinator::new(directory.path(), &mut keys, &mut hook).begin_create(&new),
    Err(Error::Conflict)
  );
  journal.phase = Phase::Deleted;
  vault_journal::persist(directory.path(), &journal).unwrap();
  keys.set(&source_identity, old.credential_key()).unwrap();
  assert_eq!(
    Coordinator::new(directory.path(), &mut keys, &mut hook).begin_create(&new),
    Err(Error::Conflict)
  );
  keys.entries.clear();
  let mut coordinator = Coordinator::new(directory.path(), &mut keys, &mut hook);
  coordinator.begin_create(&new).unwrap();
  let opened = coordinator.resume(None).unwrap();
  assert!(opened.records.same_as(&new.records));
}

#[test]
fn completed_path_retries_cleanup_and_missing_active_never_opens_stage() {
  let directory = tempfile::tempdir().unwrap();
  let vault = Vault::create(records(), None).unwrap();
  let mut keys = Keys::default();
  let mut hook = |point| {
    if point == "beforeStageCleanup" {
      Err(Error::Interrupted)
    } else {
      Ok(())
    }
  };
  {
    let mut coordinator = Coordinator::new(directory.path(), &mut keys, &mut hook);
    coordinator.begin_create(&vault).unwrap();
    assert!(matches!(coordinator.resume(None), Err(Error::Interrupted)));
  }
  assert_eq!(
    vault_journal::read(directory.path())
      .unwrap()
      .unwrap()
      .phase,
    Phase::Completed
  );
  assert!(directory.path().join(STAGED).exists());
  let mut hook = no_failure;
  Coordinator::new(directory.path(), &mut keys, &mut hook)
    .resume(None)
    .unwrap();
  assert!(!directory.path().join(STAGED).exists());
  fs::hard_link(directory.path().join(ACTIVE), directory.path().join(STAGED)).unwrap();
  fs::remove_file(directory.path().join(ACTIVE)).unwrap();
  assert!(matches!(
    Coordinator::new(directory.path(), &mut keys, &mut hook).resume(None),
    Err(Error::MissingVault)
  ));
  assert!(directory.path().join(STAGED).exists());
}

#[test]
fn unexpected_stage_phase_and_foreign_active_are_reconciliation_errors() {
  let directory = tempfile::tempdir().unwrap();
  let vault = Vault::create(records(), None).unwrap();
  let mut keys = Keys::default();
  let mut hook = no_failure;
  Coordinator::new(directory.path(), &mut keys, &mut hook)
    .begin_create(&vault)
    .unwrap();
  let mut journal = vault_journal::read(directory.path()).unwrap().unwrap();
  journal.phase = Phase::CredentialVerified;
  vault_journal::persist(directory.path(), &journal).unwrap();
  assert!(matches!(
    Coordinator::new(directory.path(), &mut keys, &mut hook).resume(None),
    Err(Error::ReconciliationFailed)
  ));
  journal.phase = Phase::InstallIntent;
  vault_journal::persist(directory.path(), &journal).unwrap();
  let foreign = Vault::create(records(), None).unwrap().seal().unwrap();
  fs::write(directory.path().join(ACTIVE), &foreign).unwrap();
  assert!(matches!(
    Coordinator::new(directory.path(), &mut keys, &mut hook).resume(None),
    Err(Error::IdentityMismatch)
  ));
  assert_eq!(fs::read(directory.path().join(ACTIVE)).unwrap(), foreign);
}

#[test]
fn wrong_password_and_pending_unlock_leave_transaction_byte_identical() {
  let directory = tempfile::tempdir().unwrap();
  let mut keys = Keys::default();
  let mut hook = no_failure;
  let mut coordinator = Coordinator::new(directory.path(), &mut keys, &mut hook);
  coordinator
    .begin_create(
      &Vault::create_for_identity(records(), Some("correct"), [1; 16], [2; 16]).unwrap(),
    )
    .unwrap();
  let names = ["vault.transaction.json", STAGED];
  let before: Vec<_> = names
    .iter()
    .map(|name| fs::read(directory.path().join(name)).unwrap())
    .collect();
  assert!(matches!(
    coordinator.resume(None),
    Err(Error::PendingUnlock)
  ));
  assert!(matches!(
    coordinator.resume(Some("wrong")),
    Err(Error::Envelope(vault_file::Error::Authentication))
  ));
  for (name, bytes) in names.iter().zip(before) {
    assert_eq!(fs::read(directory.path().join(name)).unwrap(), bytes);
  }
}

#[test]
fn credential_denial_never_installs_or_loses_journaled_selector() {
  let directory = tempfile::tempdir().unwrap();
  let vault = Vault::create(records(), None).unwrap();
  let mut keys = Keys {
    denied: true,
    ..Keys::default()
  };
  let mut hook = no_failure;
  let mut coordinator = Coordinator::new(directory.path(), &mut keys, &mut hook);
  assert_eq!(
    coordinator.begin_create(&vault),
    Err(Error::CredentialUnavailable)
  );
  assert_eq!(
    vault_journal::read(directory.path())
      .unwrap()
      .unwrap()
      .phase,
    Phase::CredentialStageIntent
  );
  assert!(!directory.path().join(ACTIVE).exists());
  assert!(!directory.path().join(STAGED).exists());
}

#[test]
fn completed_cleanup_errors_identify_stage_not_authenticated_active_vault() {
  for foreign in [false, true] {
    let directory = tempfile::tempdir().unwrap();
    let vault = Vault::create(records(), None).unwrap();
    let mut keys = Keys::default();
    let mut hook = |point| {
      if point == "beforeStageCleanup" {
        Err(Error::Interrupted)
      } else {
        Ok(())
      }
    };
    {
      let mut coordinator = Coordinator::new(directory.path(), &mut keys, &mut hook);
      coordinator.begin_create(&vault).unwrap();
      assert!(matches!(coordinator.resume(None), Err(Error::Interrupted)));
    }
    let active_before = fs::read(directory.path().join(ACTIVE)).unwrap();
    let junk = if foreign {
      Vault::create(records(), None).unwrap().seal().unwrap()
    } else {
      vec![1, 2, 3]
    };
    // Replace the directory entry, rather than mutate the shared hard-link inode.
    let mut replacement = tempfile::NamedTempFile::new_in(directory.path()).unwrap();
    replacement.write_all(&junk).unwrap();
    replacement.persist(directory.path().join(STAGED)).unwrap();
    let mut hook = no_failure;
    assert!(matches!(
      Coordinator::new(directory.path(), &mut keys, &mut hook).resume(None),
      Err(Error::StagedCleanupFailed(_))
    ));
    assert_eq!(
      fs::read(directory.path().join(ACTIVE)).unwrap(),
      active_before
    );
    assert_eq!(fs::read(directory.path().join(STAGED)).unwrap(), junk);
    let active = Envelope::read(active_before.as_slice())
      .unwrap()
      .unlock_credential(Some(*vault.credential_key()))
      .unwrap();
    assert!(active.records.same_as(&vault.records));
    // Explicit artifact recovery permits opening; no active reset/reimport.
    fs::remove_file(directory.path().join(STAGED)).unwrap();
    Coordinator::new(directory.path(), &mut keys, &mut hook)
      .resume(None)
      .unwrap();
  }
}

#[test]
fn cleanup_failure_during_completion_is_also_scoped_to_stage() {
  let directory = tempfile::tempdir().unwrap();
  let vault = Vault::create(records(), None).unwrap();
  let mut keys = Keys::default();
  let mut hook = no_failure;
  Coordinator::new(directory.path(), &mut keys, &mut hook)
    .begin_create(&vault)
    .unwrap();
  let mut hook = |point| {
    if point == "afterJournal"
      && vault_journal::read(directory.path())
        .unwrap()
        .unwrap()
        .phase
        == Phase::Completed
    {
      let mut replacement = tempfile::NamedTempFile::new_in(directory.path()).unwrap();
      replacement.write_all(b"truncated").unwrap();
      replacement.persist(directory.path().join(STAGED)).unwrap();
    }
    Ok(())
  };
  assert!(
    matches!(Coordinator::new(directory.path(), &mut keys, &mut hook)
    .resume(None),
    Err(Error::StagedCleanupFailed(cause)) if *cause == Error::Envelope(vault_file::Error::Corrupt))
  );
  assert_eq!(
    vault_journal::read(directory.path())
      .unwrap()
      .unwrap()
      .phase,
    Phase::Completed
  );
  let active = Envelope::read(File::open(directory.path().join(ACTIVE)).unwrap())
    .unwrap()
    .unlock_credential(Some(*vault.credential_key()))
    .unwrap();
  assert!(active.records.same_as(&vault.records));
}
