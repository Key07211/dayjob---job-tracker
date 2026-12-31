// The desktop's in-process port. Keep sync callbacks explicit: the tray, updater
// and redaction hooks cannot safely consume promises or stale user profiles.
function backendClient(service) {
  const { repo } = service;
  let closing;
  return Object.freeze({
    preferences() {
      const { language, desktop, updates } = repo.getSettings();
      return { language: repo.languageChosen() ? language : null,
        desktop: { openAtLogin: desktop.openAtLogin, closeToTray: desktop.closeToTray },
        autoCheck: updates.autoCheck };
    },
    profile: () => service.protection?.profile() ?? repo.getSettings().applicant,
    manage: input => service.protection.manage(input),
    review: (input,signal) => service.protection.review(input,signal),
    fileNames: () => [...repo.listResumes(), ...service.transcripts.list()].map(item => item.name),
    letterPath: async id => service.letters.filePath(id),
    resumes: { pick: async input => repo.pickResumeFile(input), file: async id => repo.getResumeFile(id) },
    transcripts: { pick: async input => service.transcripts.pick(input), file: async id => service.transcripts.file(id) },
    track: { applied: input => service.trackApplied(input), posting: url => service.postingAt(url) },
    cliUpdatePlan: id => service.cliUpdates.plan(id),
    signInPlan: () => service.claudeSignIn.plan(),
    watchSignIn: () => service.claudeSignIn.watch(),
    runNow: () => service.scheduler.runNow(),
    lastCheck: () => repo.getMeta('lastUpdateCheck'),
    saveLastCheck: at => repo.setMeta('lastUpdateCheck', at),
    lastAttempt: () => repo.getMeta('updateAttempt'),
    saveAttempt: value => repo.setMeta('updateAttempt', value),
    listen: port => service.listen(port),
    close: () => (closing ??= Promise.resolve().then(() => service.close())),
  });
}

module.exports = { backendClient };
