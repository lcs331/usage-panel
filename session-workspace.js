// Workspace browsing is independent of a model request. Durable state is IDs only.
// Layer 3 of 3: overrides call the captured PhoneWorkspace *Workspace methods explicitly,
// so the chain is PhoneSessions -> PhoneWorkspace -> this layer rather than an implicit override.
(() => {
  const base = { data: PhoneWorkspace.data, ...PhoneWorkspace.methods };
  const terminal = state => ['completed', 'failed', 'interrupted', 'cancelled', 'rejected'].includes(state);
  PhoneWorkspace.data = function () {
    return { ...base.data(), workspaceRuns: {}, workspaceDrafts: {}, workspaceUnread: {},
      workspaceReadBusy: false, workspaceReadSequence: 0, workspaceListStatus: '', workspaceListFailed: false,
      workspaceComputerState: 'idle', workspaceActiveThread: '', workspaceAtBottom: true,
      workspaceNewReply: false, workspaceCopyStatus: '', workspaceRenameOpen: false, workspaceRenameText: '',
      workspaceClock: Date.now(), workspaceClockTimer: null, workspaceLifecycleReady: false,
      workspaceLiveTimer: null, workspaceLiveFlight: null, workspaceLivePending: null, workspaceLiveVersion: '', workspaceLiveStatus: '',
      workspaceOwner: '', workspaceRunHistory: [], workspaceRemoved: {}, workspaceServerRequest: '', workspaceServerJob: '', workspacePreparedDrafts: {},
      workspaceModels: [], workspaceModel: '', workspaceEffort: '', workspaceModelsBusy: false, workspaceModelsDevice: '',
      workspaceQueue: [], workspaceQueueBusy: false };
  };
  Object.assign(PhoneWorkspace.computed, {
    workspaceRun() { return this.workspaceRuns[this.sessionDevice] || null; },
    workspaceDeviceBlocked() {
      return !!(this.workspaceRun && !terminal(this.workspaceRun.state)) || (!this.workspaceRun && this.sessionCanRecover) || ['running', 'unknown'].includes(this.workspaceComputerState);
    },
    workspaceSendLabel() {
      if (this.workspaceRun?.state === 'unknown' || this.workspaceComputerState === 'unknown') return '请求状态待核查';
      return this.workspaceDeviceBlocked ? '排队发送' : '发送';
    },
    workspaceCurrentModel() { return this.workspaceModel || this.sessionPreview?.model || ''; },
    workspaceEffortOptions() {
      const model = this.workspaceModels.find(entry => entry.model === this.workspaceCurrentModel);
      return model?.efforts || [];
    },
    workspaceLockNotice() {
      if (this.workspaceRun?.failureCode === 'session_in_use') return true;
      return this.workspaceQueueVisible().some(item => item.lastError === 'session_in_use');
    },
    workspaceCanBrowse() { return !!this.sessionDevice && !this.workspaceSetupOpen; },
    workspaceHasTask() { return !!this.workspaceRun || !!this.sessionDraft || this.sessionCanRecover; },
    workspaceCompletedChild() { return this.workspaceRun?.state === 'completed' ? this.workspaceRun.childId : ''; },
    workspaceTitle() { return this.workspaceView === 'task' ? this.sessionTitle(this.workspaceRun?.childId) : this.sessionSelected ? this.sessionTitle(this.sessionSelected) : '选择一条会话'; },
    workspaceGroups() {
      const sorted = [...this.sessionRows].sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
      return [{ name: '派生会话', rows: sorted.filter(row => row.kind === 'derived' || row.parentThreadId) },
        { name: '电脑原会话', rows: sorted.filter(row => row.kind !== 'derived' && !row.parentThreadId) }];
    },
    workspaceSelectedRow() { return this.sessionRows.find(row => row.sourceThreadId === this.sessionSelected); },
    workspaceSourceId() { return this.workspaceSelectedRow?.parentThreadId || this.sessionPreview?.parentThreadId || ''; },
    workspaceRunStatus() {
      const run = this.workspaceRun;
      if (!run) return this.workspaceComputerState === 'unknown' ? '电脑上有结果未知的请求，先核查状态再发送。' : this.workspaceComputerState === 'running' ? '电脑正在处理其他消息，可以继续浏览。' : '';
      if (run.state === 'failed' && run.failureCode === 'session_in_use') return '此会话由桌面 Codex 占用，消息未发送。请在电脑继续，或创建独立任务。';
      if (run.state === 'failed' && run.failureCode === 'request_not_submitted') return '这条消息未提交，可重新打开会话确认后发送。';
      if (run.state === 'failed' && run.failureCode === 'desktop_queue_settings_unsupported')
        return '电脑正在使用这条原会话，模型与思考等级只能沿用电脑设置；请改回「电脑默认」再发送。';
      const elapsed = Math.max(0, Math.floor((this.workspaceClock - run.since) / 1000));
      const duration = elapsed < 60 ? `${elapsed} 秒` : `${Math.floor(elapsed / 60)} 分 ${elapsed % 60} 秒`;
      return ({ sending: '正在发送到电脑', running: `电脑已接收，等待回复 · ${duration}`,
        recovering: `连接中断，正在恢复查询 · ${duration}`, unknown: '结果未知，请核查电脑会话；不会自动重发。',
        queued: '已交给电脑排队，等会话空闲后自动发送。', completed: '回复已收到，可以继续对话。', failed: '本轮失败，可核对电脑会话。', interrupted: '本轮已中断。',
        cancelled: '草稿已取消。', rejected: '电脑未接收这条消息，草稿已保留。' })[run.state] || '正在核查本次请求。';
    },
    workspaceTranscript() {
      const run = this.workspaceRun;
      const isRun = run && (this.workspaceView === 'task' || this.sessionSelected === run.childId);
      const messages = this.workspaceView === 'task' ? this.workspaceRunHistory : this.workspaceMessages;
      if (!isRun || run.historyLoaded) return messages;
      const pending = [];
      const promptAlreadyRead = messages.filter(message => message.role === 'user' && message.text === run.prompt).length > (run.baselinePromptCount || 0);
      if (run.prompt && !promptAlreadyRead) pending.push({ id: run.requestId + '-user', role: 'user', text: run.prompt, complete: true });
      const replyAlreadyRead = promptAlreadyRead && messages.at(-1)?.role === 'assistant' && messages.at(-1).text === run.finalReply;
      if (run.finalReply && !replyAlreadyRead) pending.push({ id: run.requestId + '-assistant', role: 'assistant', text: run.finalReply, complete: true });
      return [...messages, ...pending];
    }
  });
  Object.assign(PhoneWorkspace.methods, {
    workspaceValid(run) {
      return run.owner === this.userId() && run.epoch === this.sessionEpoch && this.workspaceRuns[run.device]?.requestId === run.requestId;
    },
    saveWorkspaceRuns() {
      const runs = Object.values(this.workspaceRuns).filter(run => !terminal(run.state)).map(run => ({
        owner: run.owner, device: run.device, requestId: run.requestId, operation: run.operation,
        sourceThreadId: run.sourceThreadId, childId: run.childId, jobId: run.jobId, since: run.since
      }));
      if (runs.length) localStorage.setItem('nc_workspace_runs', JSON.stringify(runs));
      else localStorage.removeItem('nc_workspace_runs');
    },
    restoreWorkspaceRuns() {
      if (this.workspaceOwner === this.userId()) return;
      for (const run of Object.values(this.workspaceRuns)) { clearTimeout(run.timer); clearTimeout(run.expiryTimer); }
      this.workspaceRuns = {}; this.workspaceDrafts = {}; this.workspaceUnread = {}; this.workspacePreparedDrafts = {}; this.workspaceOwner = this.userId();
      this.restoreWorkspaceQueue();
      let saved = [];
      try { saved = JSON.parse(localStorage.getItem('nc_workspace_runs')) || []; } catch { /* invalid records are ignored */ }
      if (!Array.isArray(saved)) saved = [];
      // Upgrade old one-request recovery without copying any prompt or reply.
      if (!saved.length) {
        try {
          const result = JSON.parse(localStorage.getItem('nc_session_result'));
          const receipt = JSON.parse(localStorage.getItem('nc_session_receipt'));
          if (result?.owner === this.userId()) saved.push({ ...result, operation: receipt?.operation || 'execute' });
        } catch { /* no old recovery */ }
      }
      for (const row of saved) {
        if (row?.owner !== this.userId() || typeof row.device !== 'string' || !row.device || typeof row.requestId !== 'string' ||
            !row.requestId || !['execute', 'continue'].includes(row.operation)) continue;
        this.workspaceRuns[row.device] = { owner: row.owner, device: row.device, requestId: row.requestId,
          operation: row.operation, sourceThreadId: row.sourceThreadId || '', childId: row.childId || '', jobId: row.jobId || '',
          since: Number.isFinite(row.since) ? row.since : Date.now(), epoch: this.sessionEpoch,
          state: 'recovering', prompt: '', finalReply: '', timer: null };
      }
      if (Object.keys(this.workspaceRuns).length) {
        this.saveWorkspaceRuns(); localStorage.removeItem('nc_session_result');
        if (this.phoneRecord('nc_session_receipt')?.operation !== 'prepare') localStorage.removeItem('nc_session_receipt');
      }
    },
    async workspaceCommand(operation, options = {}, device = this.sessionDevice) {
      const owner = this.userId(), epoch = this.sessionEpoch, requestId = crypto.randomUUID();
      await this.sessionRpc('enqueue_session_request', { p_device: device, p_payload: {
        requestId, operation, relayVersion: 1, expiresAt: new Date(Date.now() + 120000).toISOString(), ...options
      } });
      return this.workspaceReceipt(requestId, device, owner, epoch);
    },
    saveWorkspaceQueue() {
      const items = this.workspaceQueue.filter(item => item.owner === this.userId() && item.device === this.sessionDevice);
      if (items.length) localStorage.setItem('nc_workspace_queue', JSON.stringify(items));
      else localStorage.removeItem('nc_workspace_queue');
    },
    restoreWorkspaceQueue() {
      let saved = [];
      try { saved = JSON.parse(localStorage.getItem('nc_workspace_queue')) || []; } catch { saved = []; }
      if (!Array.isArray(saved)) saved = [];
      this.workspaceQueue = saved.filter(item => item && typeof item.id === 'string' && typeof item.device === 'string' &&
        typeof item.sessionId === 'string' && typeof item.prompt === 'string' && item.prompt.length > 0 && item.prompt.length <= 32000 &&
        item.owner === this.userId()).map(item => ({ ...item, attempts: Number(item.attempts) || 0 }));
    },
    workspaceQueueVisible() {
      return this.workspaceQueue.filter(item => item.owner === this.userId() && item.device === this.sessionDevice &&
        item.sessionId === this.sessionSelected);
    },
    queueWorkspacePrompt(prompt, model = this.workspaceModel, effort = this.workspaceEffort) {
      const text = String(prompt || '').trim();
      if (!text || text.length > 32000 || !this.sessionSelected) return false;
      this.workspaceQueue.push({ id: crypto.randomUUID(), owner: this.userId(), device: this.sessionDevice,
        sessionId: this.sessionSelected, prompt: text, model: model || '', effort: effort || '',
        createdAt: Date.now(), attempts: 0 });
      this.saveWorkspaceQueue(); this.scheduleWorkspaceQueue(0);
      return true;
    },
    clearWorkspaceQueue() {
      this.workspaceQueue = this.workspaceQueue.filter(item => !(item.owner === this.userId() && item.device === this.sessionDevice &&
        item.sessionId === this.sessionSelected));
      this.saveWorkspaceQueue(); this.sessionStatus = '已清空当前会话的排队消息。';
    },
    scheduleWorkspaceQueue(delay = 0) {
      clearTimeout(this.workspaceQueueTimer); this.workspaceQueueTimer = null;
      this.workspaceQueueTimer = setTimeout(() => { this.pumpWorkspaceQueue(); }, Math.max(0, delay));
    },
    queueBackoff(attempts) { return [5000, 10000, 20000, 30000][Math.min(Math.max(attempts - 1, 0), 3)]; },
    async pumpWorkspaceQueue() {
      clearTimeout(this.workspaceQueueTimer); this.workspaceQueueTimer = null;
      if (!this.sessionDevice || document.visibilityState === 'hidden') return;
      if (this.workspaceQueueBusy) return this.scheduleWorkspaceQueue(4000);
      const item = this.workspaceQueue.find(entry => entry.owner === this.userId() && entry.device === this.sessionDevice &&
        entry.sessionId === this.sessionSelected);
      if (!item) return;
      if (this.sessionBusy || (this.workspaceRun && !terminal(this.workspaceRun.state))) return this.scheduleWorkspaceQueue(4000);
      this.workspaceQueueBusy = true;
      const draftKey = this.workspaceDraftKey(this.sessionSelected);
      const prior = { task: this.sessionTask, model: this.workspaceModel, effort: this.workspaceEffort, draft: this.workspaceDrafts[draftKey] };
      let result = null;
      try {
        this.sessionTask = item.prompt; this.workspaceModel = item.model || ''; this.workspaceEffort = item.effort || '';
        result = await this.continuePhoneSession(true);
      } catch { result = { retry: true }; }
      finally {
        this.workspaceQueueBusy = false;
        const sent = ['running', 'completed', 'unknown', 'recovering'].includes(result?.state);
        if (!sent) {
          this.sessionTask = prior.task; this.workspaceModel = prior.model; this.workspaceEffort = prior.effort;
          this.workspaceDrafts[draftKey] = prior.draft;
        }
      }
      if (['running', 'completed', 'unknown', 'recovering'].includes(result?.state)) {
        this.workspaceQueue = this.workspaceQueue.filter(entry => entry.id !== item.id); this.saveWorkspaceQueue();
        return;
      }
      if (result?.retry) {
        item.attempts = (Number(item.attempts) || 0) + 1; item.lastError = result.failureCode || item.lastError || ''; this.saveWorkspaceQueue();
        this.sessionStatus = '电脑仍占用这条会话，队列等待中；可创建独立任务立即执行。';
        this.scheduleWorkspaceQueue(this.queueBackoff(item.attempts));
        return;
      }
      this.workspaceQueue = this.workspaceQueue.filter(entry => entry.id !== item.id); this.saveWorkspaceQueue();
      if (!this.sessionTask.trim()) this.sessionTask = item.prompt;
      this.sessionStatus = '排队消息发送失败，请核查后重试。';
    },
    async loadWorkspaceModels() {
      if (this.workspaceModelsBusy) return;
      if (this.workspaceModels.length && this.workspaceModelsDevice === this.sessionDevice) return;
      this.workspaceModelsBusy = true;
      try {
        const reply = await this.workspaceCommand('models', {});
        if (reply.status === 'models' && Array.isArray(reply.data?.models)) {
          this.workspaceModels = reply.data.models;
          this.workspaceModelsDevice = this.sessionDevice;
        }
      } catch { /* keep the session default when the catalog is unavailable */ }
      finally { this.workspaceModelsBusy = false; }
    },
    async workspaceReceipt(requestId, device, owner, epoch) {
      for (let i = 0; i < 35; i++) {
        if (owner !== this.userId() || epoch !== this.sessionEpoch) throw new Error('workspace_changed');
        const rows = await this.sessionRpc('session_command_receipt', { p_device: device, p_request: requestId });
        if (owner !== this.userId() || epoch !== this.sessionEpoch) throw new Error('workspace_changed');
        const row = rows?.[0];
        if (row && ['done', 'failed'].includes(row.status)) {
          const reply = row.result ? JSON.parse(row.result) : { v: 1, status: 'unknown' };
          if (reply?.v !== 1 || typeof reply.status !== 'string') throw new Error('invalid_receipt');
          return reply;
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      throw new Error('receipt_timeout');
    },
    resetPhoneSessions() {
      this.stopWorkspaceLive(); this.workspaceLiveVersion = ''; this.workspaceLivePending = null;
      this.workspaceReadSequence++;
      base.resetPhoneSessionsWorkspace.call(this);
      this.workspaceReadBusy = false; this.workspaceRenameOpen = false;
      this.workspaceComputerState = 'idle'; this.workspaceActiveThread = ''; this.workspaceListStatus = '';
      this.restoreWorkspaceRuns();
      this.projectWorkspaceRun();
    },
    async loadSessionDevices() {
      await base.loadSessionDevicesWorkspace.call(this);
      this.restoreWorkspaceRuns(); this.installWorkspaceLifecycle();
      if (this.sessionDevice) {
        this.projectWorkspaceRun();
        if (this.sessionListReady) {
          if (!this.sessionRows.length) await this.refreshWorkspaceSessions();
          const target = this.workspaceRequestedSession();
          if (target) {
            await this.openWorkspaceSession(target);
            const url = new URL(window.location.href); url.searchParams.delete('sessionId');
            window.history.replaceState({}, '', url);
          }
          if (this.sessionSelected && !this.workspaceMessages.length) await this.openWorkspaceSession(this.sessionSelected);
        }
      }
      for (const run of Object.values(this.workspaceRuns)) if (!terminal(run.state)) this.queryWorkspaceRun(run, true);
    },
    applyPhoneReceipt(reply, operation) {
      base.applyPhoneReceiptWorkspace.call(this, reply, operation);
      if (reply.status === 'draft' && reply.data?.sourceThreadId && reply.data?.newThreadId) {
        const draft = { ...reply.data, state: 'draft' };
        this.workspacePreparedDrafts[this.sessionDevice + ':' + draft.sourceThreadId] = draft;
        this.workspacePreparedDrafts[this.sessionDevice + ':' + draft.newThreadId] = draft;
        this.sessionDraft = [draft.sourceThreadId, draft.newThreadId].includes(this.sessionSelected) ? draft : null;
        this.upsertWorkspaceChild(reply.data, 'draft');
      }
    },
    projectWorkspaceRun() {
      const run = this.workspaceRun;
      this.sessionBusy = false;
      this.sessionCanRecover = run ? !terminal(run.state) : this.recoverablePhoneReceipt()?.operation === 'prepare';
      this.sessionResultPending = !!run && ['sending', 'running', 'recovering'].includes(run.state);
      this.sessionResultRequest = run?.requestId || '';
      this.sessionFinalReply = run?.finalReply || '';
      this.sessionResultExpires = run?.expiresAt || '';
      this.sessionSubmitted = !!run && run.state !== 'rejected';
      if (run?.childId && this.sessionDraft?.state !== 'draft') this.sessionDraft = { sourceThreadId: run.sourceThreadId, newThreadId: run.childId,
        jobId: run.jobId, state: run.state };
    },
    async listPhoneSessions(next = false) { return this.refreshWorkspaceSessions(next); },
    workspaceRequestedSession() {
      const id = new URLSearchParams(window.location.search).get('sessionId') || '';
      return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ? id : '';
    },
    async refreshWorkspaceSessions(next = false) {
      if (!this.sessionDevice || this.workspaceReadBusy) return;
      const device = this.sessionDevice, epoch = this.sessionEpoch;
      const prior = this.sessionRows;
      this.workspaceReadBusy = true; this.workspaceListFailed = false; this.workspaceListStatus = '正在读取会话列表…';
      try {
        const reply = await this.workspaceCommand('list', next && this.sessionCursor ? { cursor: this.sessionCursor } : {});
        if (device !== this.sessionDevice || epoch !== this.sessionEpoch) return;
        if (reply.status !== 'listed' || !Array.isArray(reply.data?.sessions)) {
          if (reply.status === 'disabled') { this.sessionSetupBlocked = true; this.sessionListReady = false; }
          throw new Error('list_unavailable');
        }
        this.workspaceSetupOpen = false; this.sessionSetupBlocked = false; this.sessionListReady = true;
        this.sessionRows = [...new Map([...(next ? prior : []), ...reply.data.sessions].map(row => [row.sourceThreadId, row])).values()];
        this.sessionCursor = reply.data.nextCursor || null;
        this.workspaceComputerState = reply.data.computerState || 'idle'; this.workspaceActiveThread = reply.data.activeThreadId || '';
        this.workspaceServerRequest = reply.data.activeRequestId || ''; this.workspaceServerJob = reply.data.activeJobId || '';
        this.workspaceListStatus = this.sessionRows.length ? '' : '电脑已连接，暂无可用会话。';
        this.sessionStatus = this.workspaceListStatus || '会话列表已更新。'; this.rememberWorkspace();
      } catch {
        if (device === this.sessionDevice && epoch === this.sessionEpoch) {
          this.workspaceListFailed = true;
          this.workspaceListStatus = '电脑离线或列表暂不可读取；已保留上次列表，请检查连接后刷新。';
          this.sessionStatus = this.workspaceListStatus;
        }
      } finally { if (device === this.sessionDevice && epoch === this.sessionEpoch) this.workspaceReadBusy = false; }
    },
    workspaceDraftKey(id = this.sessionSelected) { return this.sessionDevice + ':' + id; },
    saveWorkspaceDraft() { if (this.sessionSelected) this.workspaceDrafts[this.workspaceDraftKey()] = this.sessionTask; },
    async openWorkspaceSession(id, options = {}) {
      if (!this.sessionDevice || !id) return;
      const switchingSession = !!this.sessionSelected && this.sessionSelected !== id;
      this.stopWorkspaceLive(); this.workspaceLiveVersion = ''; this.workspaceLivePending = null;
      this.saveWorkspaceDraft();
      const preserveScroll = !!options.preserveScroll;
      const sequence = ++this.workspaceReadSequence, device = this.sessionDevice, epoch = this.sessionEpoch;
      this.workspaceReadBusy = false;
      this.sessionSelected = id; this.workspaceView = 'source'; this.workspaceSidebarOpen = false;
      this.sessionDraft = this.workspacePreparedDrafts[device + ':' + id] || null;
      this.workspaceComposeOpen = false; this.workspaceRenameOpen = false; this.sessionPreview = null;
      this.sessionCwdConsent = false; this.sessionContextConsent = false;
      if (switchingSession) { this.workspaceModel = ''; this.workspaceEffort = ''; }
      this.sessionTask = this.workspaceDrafts[this.workspaceDraftKey(id)] || '';
      this.workspaceUnread[this.workspaceDraftKey(id)] = false;
      if (!options.keepMessages) { this.workspaceMessages = []; this.workspaceHistoryComplete = false; this.workspaceLatestLoaded = false; }
      this.workspaceCursor = null; this.workspaceHistoryStatus = '正在读取会话正文…';
      this.rememberWorkspace();
      try {
        const reply = await this.workspaceCommand('preview', { sourceThreadId: id });
        if (sequence !== this.workspaceReadSequence || device !== this.sessionDevice || epoch !== this.sessionEpoch) return;
        if (reply.status !== 'previewed' || reply.data?.sourceThreadId !== id) throw new Error('preview_unavailable');
        this.sessionPreview = reply.data; this.sessionCwd = reply.data.cwd;
        const known = this.sessionRows.find(row => row.sourceThreadId === id);
        if (known) { if (reply.data.name) known.name = reply.data.name; }
        else this.sessionRows.unshift({ sourceThreadId: id, name: reply.data.name || id,
          kind: reply.data.parentThreadId ? 'derived' : 'source', parentThreadId: reply.data.parentThreadId || null });
        this.workspaceCursor = reply.data.bodyVersion === 1 ? reply.data.nextMessageCursor : null;
        this.workspaceHistoryStatus = reply.data.bodyVersion === 1 ? '' : '电脑程序暂只支持短摘录，升级后可读取正文。';
        if (reply.data.bodyVersion === 1) {
          if (this.workspaceCursor) await this.loadWorkspaceMessages({ initial: true, preserveScroll, reset: !!options.keepMessages });
          else this.workspaceHistoryComplete = true;
        }
        await this.loadWorkspaceModels();
      } catch {
        if (sequence === this.workspaceReadSequence && epoch === this.sessionEpoch)
          this.workspaceHistoryStatus = '正文暂未读到，请重新读取；已有请求不会重发。';
      }
      if (!preserveScroll) { this.workspaceAtBottom = true; this.workspaceNewReply = false; this.scrollWorkspaceBottom(); }
      if (sequence === this.workspaceReadSequence && device === this.sessionDevice && epoch === this.sessionEpoch) this.scheduleWorkspaceLive(0);
    },
    workspaceLiveActive() {
      return this.signedIn !== false && this.tab === 'task' && document.visibilityState !== 'hidden' &&
        !!this.sessionDevice && !!this.sessionSelected && this.workspaceView === 'source';
    },
    stopWorkspaceLive() {
      clearTimeout(this.workspaceLiveTimer); this.workspaceLiveTimer = null; this.workspaceLiveFlight = null;
    },
    scheduleWorkspaceLive(delay = 2000) {
      clearTimeout(this.workspaceLiveTimer); this.workspaceLiveTimer = null;
      if (this.workspaceLiveActive()) this.workspaceLiveTimer = setTimeout(() => this.refreshWorkspaceLive(), delay);
    },
    async refreshWorkspaceLive() {
      if (!this.workspaceLiveActive() || this.workspaceLiveFlight) return;
      if (this.workspaceReadBusy) { this.scheduleWorkspaceLive(); return; }
      clearTimeout(this.workspaceLiveTimer); this.workspaceLiveTimer = null;
      const flight = { source: this.sessionSelected, device: this.sessionDevice, epoch: this.sessionEpoch,
        sequence: this.workspaceReadSequence, owner: this.userId() };
      this.workspaceLiveFlight = flight;
      const sameContext = () => flight.source === this.sessionSelected && flight.device === this.sessionDevice &&
        flight.epoch === this.sessionEpoch && flight.sequence === this.workspaceReadSequence && flight.owner === this.userId() && this.workspaceLiveActive();
      const valid = () => this.workspaceLiveFlight === flight && sameContext();
      let more = false;
      try {
        const pending = this.workspaceLivePending;
        const reply = await this.workspaceCommand('preview', { sourceThreadId: flight.source,
          ...(pending ? { previewId: pending.previewId, cursor: 'live-v1:' + pending.cursor } : { cursor: 'live-v1:' + this.workspaceLiveVersion }) }, flight.device);
        if (!valid()) return;
        const data = reply.data;
        const updateCapabilities = () => {
          const state = data?.liveState, preview = this.sessionPreview;
          if (preview?.sourceThreadId === flight.source && state && state.cwd === preview.cwd && state.model === preview.model &&
            state.provider === preview.provider && state.parentThreadId === preview.parentThreadId &&
            typeof state.canContinue === 'boolean' && typeof state.canIntervene === 'boolean') {
            preview.canContinue = state.canContinue; preview.canIntervene = state.canIntervene;
          }
        };
        if (reply.status === 'unchanged' && data?.sourceThreadId === flight.source && data.liveVersion === this.workspaceLiveVersion) {
          updateCapabilities(); this.workspaceLiveStatus = '正在自动同步'; return;
        }
        if (reply.status !== 'messages' || data?.sourceThreadId !== flight.source || typeof data.previewId !== 'string' ||
          typeof data.liveVersion !== 'string' || !/^[A-F0-9]{64}$/.test(data.liveVersion) ||
          !Array.isArray(data.messages) || data.messages.length > 100 || (data.nextCursor !== null && typeof data.nextCursor !== 'string') ||
          pending && (data.previewId !== pending.previewId || data.liveVersion !== pending.version || data.nextCursor === pending.cursor)) throw new Error('invalid_live_page');
        const batch = pending || { previewId: data.previewId, version: data.liveVersion, rows: [],
          baseline: this.workspaceMessages.at(-1) ? { ...this.workspaceMessages.at(-1) } : null };
        const rows = [];
        for (const part of data.messages) {
          if (typeof part.id !== 'string' || !['user', 'assistant'].includes(part.role) || typeof part.text !== 'string' ||
            !Number.isSafeInteger(part.offset) || part.offset < 0 || typeof part.complete !== 'boolean' || rows.some(row => row.id === part.id)) throw new Error('invalid_live_message');
          rows.push({ ...part });
        }
        for (const newer of batch.rows) {
          const older = rows.find(row => row.id === newer.id);
          if (older) {
            if (older.role !== newer.role) throw new Error('invalid_live_chunk');
            if (older.offset === newer.offset && older.text === newer.text) { older.complete ||= newer.complete; continue; }
            if (older.offset + older.text.length !== newer.offset) throw new Error('invalid_live_chunk');
            older.text += newer.text; older.complete = newer.complete;
          } else rows.push(newer);
        }
        batch.rows = rows;
        const overlap = batch.baseline && rows.find(row => row.id === batch.baseline.id);
        const connected = overlap && overlap.offset === 0;
        let needsBackfill = rows.some(row => row.offset !== 0 || !row.complete);
        const done = data.nextCursor === null && (!batch.baseline || !!connected);
        const fresh = rows.map(row => {
          const old = this.workspaceMessages.find(value => value.id === row.id);
          if (!old || row.offset === 0) return { ...row };
          needsBackfill = true; // A matching suffix cannot prove that the old prefix is unchanged.
          if (old.role !== row.role) throw new Error('live_role_changed');
          const begin = Math.max(old.offset, row.offset), end = Math.min(old.offset + old.text.length, row.offset + row.text.length);
          if (begin > end) { needsBackfill = true; return { ...old }; }
          if (old.text.slice(begin - old.offset, end - old.offset) !== row.text.slice(begin - row.offset, end - row.offset)) { needsBackfill = true; return { ...old }; }
          if (old.offset < row.offset) return { ...row, offset: old.offset, text: old.text.slice(0, row.offset - old.offset) + row.text };
          return { ...row };
        });
        const ids = new Set(fresh.map(row => row.id));
        const merged = [...this.workspaceMessages.filter(row => !ids.has(row.id)), ...fresh];
        const changed = JSON.stringify(merged) !== JSON.stringify(this.workspaceMessages);
        if (changed) {
          const scroll = this.workspaceScrollSnapshot(); this.workspaceMessages = merged;
          this.afterWorkspaceRender(() => {
            if (!sameContext()) return;
            const element = this.$refs?.workspaceTranscript;
            if (element) {
              if (scroll.atBottom) element.scrollTop = element.scrollHeight;
              else if (scroll.anchor?.isConnected) element.scrollTop = scroll.top + scroll.anchor.getBoundingClientRect().top - scroll.anchorTop;
              else element.scrollTop = scroll.top;
            }
          });
          if (!scroll.atBottom) this.workspaceNewReply = true;
        }
        updateCapabilities();
        this.workspaceLatestLoaded = !!this.workspaceMessages.length && this.workspaceMessages.at(-1).offset === 0 && this.workspaceMessages.at(-1).complete;
        this.workspaceLiveStatus = '正在自动同步';
        if (done && !needsBackfill) { this.workspaceLivePending = null; this.workspaceLiveVersion = data.liveVersion; }
        else {
          if (data.nextCursor === null) throw new Error('incomplete_live_prefix');
          batch.cursor = data.nextCursor; this.workspaceLivePending = batch; more = true;
        }
      } catch {
        if (valid()) { this.workspaceLivePending = null; this.workspaceLiveVersion = ''; this.workspaceLiveStatus = '同步暂不可用，正在重连'; }
      } finally {
        if (this.workspaceLiveFlight === flight) {
          this.workspaceLiveFlight = null; this.scheduleWorkspaceLive(more ? 0 : 2000);
        }
      }
    },
    async previewPhoneSession() { return this.openWorkspaceSession(this.sessionSelected); },
    async loadWorkspaceMessages(options = {}) {
      if (!this.sessionPreview || !this.workspaceCursor || this.workspaceReadBusy) return;
      const sequence = this.workspaceReadSequence, epoch = this.sessionEpoch, device = this.sessionDevice;
      const preview = this.sessionPreview.previewId, source = this.sessionPreview.sourceThreadId, cursor = this.workspaceCursor;
      const scroll = this.workspaceScrollSnapshot();
      this.workspaceReadBusy = true; this.workspaceHistoryStatus = '正在读取会话正文…';
      try {
        const reply = await this.workspaceCommand('preview', { sourceThreadId: source, previewId: preview, cursor });
        if (sequence !== this.workspaceReadSequence || device !== this.sessionDevice || epoch !== this.sessionEpoch || this.sessionPreview?.previewId !== preview) return;
        const data = reply.data;
        if (reply.status !== 'messages' || data?.previewId !== preview || data.sourceThreadId !== source ||
          !Array.isArray(data.messages) || data.messages.length > 100 || (data.nextCursor !== null && typeof data.nextCursor !== 'string') || data.nextCursor === cursor)
          throw new Error('invalid_messages');
        const initial = cursor === 'latest' || options.initial || this.workspaceMessages.length === 0;
        const messages = options.reset ? [] : this.workspaceMessages.map(message => ({ ...message }));
        for (const part of data.messages) {
          if (typeof part.id !== 'string' || !['user', 'assistant'].includes(part.role) || typeof part.text !== 'string' ||
              !Number.isSafeInteger(part.offset) || part.offset < 0 || typeof part.complete !== 'boolean') throw new Error('invalid_message');
          const existing = messages.find(message => message.id === part.id);
          if (existing) {
            if (existing.role !== part.role) throw new Error('invalid_chunk');
            if (part.offset + part.text.length === existing.offset) {
              existing.text = part.text + existing.text; existing.offset = part.offset; existing.complete = existing.complete || part.complete;
            } else if (part.offset >= existing.offset && part.offset + part.text.length <= existing.offset + existing.text.length) {
              // This immutable history chunk is already covered by a newer live body.
            } else throw new Error('invalid_chunk');
          } else { messages.push({ ...part }); }
        }
        if (!initial) {
          const older = data.messages.map(part => messages.find(message => message.id === part.id)).filter(Boolean);
          const olderIds = new Set(older.map(message => message.id));
          this.workspaceMessages.forEach(message => { if (!olderIds.has(message.id)) older.push(message); });
          messages.splice(0, messages.length, ...older);
        }
        this.workspaceMessages = messages; this.workspaceCursor = data.nextCursor; this.workspaceHistoryComplete = data.nextCursor === null;
        this.workspaceLatestLoaded = messages.length > 0 && messages.at(-1).complete && messages.at(-1).offset === 0;
        const partial = messages.some(message => !message.complete);
        this.workspaceHistoryStatus = partial ? '正在补全最新消息…' : this.workspaceHistoryComplete ? (messages.length ? '已到最早消息。' : '暂无可展示的用户消息或 AI 回复。') : '向上滑动可加载更早消息。';
        if (partial) this.scheduleWorkspaceLive(0);
        if (this.workspaceHistoryComplete && this.workspaceRun?.childId === source && terminal(this.workspaceRun.state)) this.workspaceRun.historyLoaded = true;
        this.afterWorkspaceRender(() => {
          const element = this.$refs?.workspaceTranscript;
          if (!element) return;
          if (initial && !options.preserveScroll) element.scrollTop = element.scrollHeight;
          else if (cursor !== 'latest' && !initial) {
            if (scroll.anchor?.isConnected) element.scrollTop += scroll.anchor.getBoundingClientRect().top - scroll.anchorTop;
            else element.scrollTop = scroll.top + (element.scrollHeight - scroll.height);
          }
          else if (options.preserveScroll || !scroll.atBottom) element.scrollTop = scroll.top;
          else element.scrollTop = element.scrollHeight;
        });
      } catch {
        if (sequence === this.workspaceReadSequence && epoch === this.sessionEpoch) this.workspaceHistoryStatus = '正文暂未读到，可再读取同一页，不会发送模型任务。';
      } finally { if (sequence === this.workspaceReadSequence && device === this.sessionDevice && epoch === this.sessionEpoch) this.workspaceReadBusy = false; }
    },
    async preparePhoneSession() {
      if (this.workspaceDeviceBlocked || this.sessionCanRecover || !this.sessionPreview || !this.sessionCwdConsent || !this.sessionCwd.trim() || this.sessionBusy) return;
      const sequence = this.workspaceReadSequence, device = this.sessionDevice, epoch = this.sessionEpoch;
      const source = this.sessionPreview.sourceThreadId;
      this.sessionBusy = true;
      let accepted = false;
      try {
        // Preparing is recoverable too: retain correlation before creating a child.
        const requestId = crypto.randomUUID(); this.rememberPhoneReceipt(requestId, 'prepare');
        await this.sessionRpc('enqueue_session_request', { p_device: device, p_payload: { requestId, operation: 'prepare', relayVersion: 1,
          expiresAt: new Date(Date.now() + 120000).toISOString(), sourceThreadId: source,
          previewId: this.sessionPreview.previewId, cwd: this.sessionCwd.trim(), confirmSharedCwd: true } });
        accepted = true;
        const reply = await this.workspaceReceipt(requestId, device, this.userId(), epoch);
        if (sequence !== this.workspaceReadSequence || device !== this.sessionDevice || epoch !== this.sessionEpoch) return;
        if (['failed', 'disabled', 'expired'].includes(reply.status)) {
          localStorage.removeItem('nc_session_receipt'); this.sessionCanRecover = false; this.sessionStatus = '电脑未创建草稿，请核对会话与工作目录。'; return;
        }
        if (reply.status !== 'draft' || reply.data?.sourceThreadId !== source || typeof reply.data.newThreadId !== 'string' || reply.data.newThreadId === source) throw new Error('prepare_failed');
        this.sessionDraft = { ...reply.data, state: 'draft' };
        this.workspacePreparedDrafts[device + ':' + source] = this.sessionDraft;
        this.workspacePreparedDrafts[device + ':' + reply.data.newThreadId] = this.sessionDraft;
        this.sessionSubmitted = false; this.sessionContextConsent = false;
        this.upsertWorkspaceChild(reply.data, 'draft'); this.sessionStatus = '独立草稿已准备好，填写消息后发送。';
        this.saveWorkspaceDraft(); this.sessionSelected = reply.data.newThreadId;
        this.sessionTask = this.workspaceDrafts[device + ':' + source] || ''; this.workspaceComposeOpen = true;
        this.rememberWorkspace();
        localStorage.removeItem('nc_session_receipt');
      } catch (error) {
        if (device === this.sessionDevice && epoch === this.sessionEpoch) {
          if (!accepted && [400, 401, 403, 404, 409, 422].includes(error?.status)) {
            localStorage.removeItem('nc_session_receipt'); this.sessionCanRecover = false; this.sessionStatus = '电脑未接收创建请求，请核对后再试。';
          } else { this.sessionCanRecover = true; this.sessionStatus = '草稿创建结果待核查，请查询上次请求，不要重复创建。'; }
        }
      }
      finally { if (device === this.sessionDevice && epoch === this.sessionEpoch) this.sessionBusy = false; }
    },
    upsertWorkspaceChild(data, state) {
      if (!data.newThreadId || data.newThreadId === data.sourceThreadId) return;
      if (this.workspaceRemoved[this.sessionDevice + ':' + data.newThreadId]) return;
      const previous = this.sessionRows.find(row => row.sourceThreadId === data.newThreadId);
      const name = data.name || previous?.name || this.sessionTitle(data.sourceThreadId) + ' · 派生 1';
      const row = { ...previous, sourceThreadId: data.newThreadId, name, kind: 'derived', parentThreadId: data.sourceThreadId,
        updatedAt: data.updatedAt || previous?.updatedAt || new Date().toISOString(), state, model: data.model || previous?.model || '' };
      this.sessionRows = [row, ...this.sessionRows.filter(item => item.sourceThreadId !== row.sourceThreadId)];
    },
    executePhoneSession() {
      const draft = this.sessionDraft;
      if (!draft || draft.state !== 'draft' || ![draft.sourceThreadId, draft.newThreadId].includes(this.sessionSelected) ||
          !this.sessionContextConsent || !this.sessionTask.trim() || this.sessionCanRecover || this.workspaceDeviceBlocked || this.sessionBusy) return;
      return this.startWorkspaceRun('execute', { sourceThreadId: draft.sourceThreadId, jobId: draft.jobId, childId: draft.newThreadId, cwd: draft.cwd });
    },
    async continuePhoneSession(fromQueue = false) {
      const child = this.sessionPreview;
      const source = child && !child.parentThreadId && child.canIntervene;
      const prompt = this.sessionTask;
      const model = this.workspaceModel, effort = this.workspaceEffort;
      if (!prompt.trim() || this.sessionBusy) return { retry: fromQueue };
      if (!fromQueue) {
        if ((!source && !child?.canContinue) || (source && !this.desktopInterveneConsent) || !this.workspaceHistoryReady) return { retry: false };
        // The computer is already busy: keep the message locally instead of rejecting it.
        if (this.workspaceDeviceBlocked || (this.workspaceRun && !terminal(this.workspaceRun.state))) {
          if (!this.queueWorkspacePrompt(prompt, model, effort)) return { retry: false };
          this.sessionTask = ''; this.workspaceDrafts[this.workspaceDraftKey(this.sessionSelected)] = '';
          this.sessionStatus = '电脑正占用这条会话，消息已排队；也可以创建独立任务立即执行。';
          return { queued: true };
        }
      }
      if (!child) return { retry: fromQueue };
      const target = child.sourceThreadId;
      const device = this.sessionDevice, epoch = this.sessionEpoch, sequence = this.workspaceReadSequence;
      let freshPreview;
      this.sessionBusy = true;
      try {
        // Live snapshots are read-only. Renew the preview before sending.
        const reply = await this.workspaceCommand('preview', { sourceThreadId: target });
        if (device !== this.sessionDevice || epoch !== this.sessionEpoch || sequence !== this.workspaceReadSequence ||
          this.sessionTask !== prompt || (!fromQueue && source && !this.desktopInterveneConsent)) return { retry: fromQueue };
        const fresh = reply.data;
        if (reply.status !== 'previewed' || fresh?.sourceThreadId !== target) return { retry: fromQueue };
        if (fresh.cwd !== child.cwd || fresh.model !== child.model || fresh.provider !== child.provider) {
          this.sessionStatus = '会话配置已变化，请重新确认后发送。'; return { retry: false };
        }
        if (source ? !fresh.canIntervene : !fresh.canContinue) {
          if (!fromQueue && this.queueWorkspacePrompt(prompt, model, effort)) {
            this.sessionTask = ''; this.workspaceDrafts[this.workspaceDraftKey(this.sessionSelected)] = '';
            this.sessionStatus = '电脑正占用这条会话，消息已排队；也可以创建独立任务立即执行。';
          }
          return { retry: true };
        }
        freshPreview = fresh;
      } catch { if (!fromQueue) this.sessionStatus = '无法确认最新会话，消息尚未发送。'; return { retry: true }; }
      finally { if (device === this.sessionDevice && epoch === this.sessionEpoch) this.sessionBusy = false; }
      const result = await this.startWorkspaceRun('continue', { sourceThreadId: source ? target : child.parentThreadId, jobId: target, childId: target,
        previewId: freshPreview.previewId, cwd: child.cwd }, fromQueue);
      if (fromQueue) return result;
      if (result?.failureCode && await this.deferPhoneSession(prompt, model, effort)) return { state: 'queued' };
      if (result?.failureCode && this.queueWorkspacePrompt(prompt, model, effort)) {
        this.sessionTask = ''; this.workspaceDrafts[this.workspaceDraftKey(this.sessionSelected)] = '';
        this.sessionStatus = '电脑正占用这条会话，消息已排队；也可以创建独立任务立即执行。';
      }
      return result;
    },
    async deferPhoneSession(prompt, model, effort) {
      const child = this.sessionPreview;
      if (!child || child.parentThreadId || !prompt.trim()) return false;
      try {
        const reply = await this.workspaceCommand('preview', { sourceThreadId: child.sourceThreadId });
        const fresh = reply.data;
        if (reply.status !== 'previewed' || fresh?.sourceThreadId !== child.sourceThreadId || !fresh.canIntervene ||
            fresh.cwd !== child.cwd || fresh.model !== child.model || fresh.provider !== child.provider) return false;
        const run = await this.startWorkspaceRun('continue', { sourceThreadId: child.sourceThreadId,
          jobId: child.sourceThreadId, childId: child.sourceThreadId, previewId: fresh.previewId, cwd: child.cwd, defer: true });
        return ['queued', 'running', 'completed', 'unknown', 'recovering'].includes(run?.state);
      } catch { return false; }
    },

    async startWorkspaceRun(operation, details, fromQueue = false) {
      const prompt = this.sessionTask.trim(), device = this.sessionDevice;
      const run = { owner: this.userId(), epoch: this.sessionEpoch, device, requestId: crypto.randomUUID(), operation, ...details,
        state: 'sending', since: Date.now(), prompt, finalReply: '', historyLoaded: false, timer: null,
        baselinePromptCount: this.workspaceMessages.filter(message => message.role === 'user' && message.text === prompt).length };
      // Persist before dispatch. Failed persistence prevents dispatch.
      const previous = this.workspaceRuns[device]; this.workspaceRuns[device] = run;
      try { this.saveWorkspaceRuns(); } catch { this.workspaceRuns[device] = previous; this.sessionStatus = '无法保存请求关联，消息尚未发送。'; return { state: 'rejected' }; }
      clearTimeout(previous?.timer); clearTimeout(previous?.expiryTimer);
      localStorage.removeItem('nc_session_receipt'); localStorage.removeItem('nc_session_result');
      const active = this.workspaceRuns[device];
      this.workspaceRunHistory = this.workspaceMessages.map(message => ({ ...message }));
      this.workspaceSentPrompt = prompt; this.workspaceView = 'source'; this.workspaceComposeOpen = false;
      this.sessionSelected = details.childId; this.sessionTask = ''; this.workspaceDrafts[this.workspaceDraftKey(details.childId)] = '';
      this.workspaceDrafts[this.workspaceDraftKey(details.sourceThreadId)] = ''; this.sessionContextConsent = false;
      this.projectWorkspaceRun(); this.rememberWorkspace(); this.scrollWorkspaceBottom();
      if (operation === 'execute') {
        delete this.workspacePreparedDrafts[device + ':' + details.sourceThreadId];
        delete this.workspacePreparedDrafts[device + ':' + details.childId];
      }
      let accepted = false;
      try {
        const { childId, ...options } = details;
        const chosen = {};
        if (this.workspaceModel) chosen.model = this.workspaceModel;
        if (this.workspaceEffort) chosen.effort = this.workspaceEffort;
        await this.sessionRpc('enqueue_session_request', { p_device: device, p_payload: { requestId: active.requestId, operation,
          relayVersion: 1, expiresAt: new Date(Date.now() + 120000).toISOString(), ...options, ...chosen, prompt, confirmContext: true } });
        accepted = true;
        const reply = await this.workspaceReceipt(active.requestId, device, active.owner, active.epoch);
        if (!this.workspaceValid(active)) return { state: 'unknown' };
        if (reply.status === 'running' || reply.status === 'completed') {
          if (reply.data?.newThreadId !== active.childId || reply.data?.sourceThreadId !== active.sourceThreadId) throw new Error('wrong_run');
          active.state = 'running'; this.upsertRunRow(active);
        } else if (reply.status === 'queued') {
          active.state = 'queued'; this.projectWorkspaceRun();
        } else if (['failed', 'disabled', 'expired'].includes(reply.status)) {
          const retryable = ['session_in_use', 'computer_busy', 'computer_outcome_unknown', 'request_not_submitted', 'desktop_queue_settings_unsupported'];
          active.failureCode = retryable.includes(reply.code) ? reply.code : '';
          active.state = active.failureCode ? 'failed' : 'rejected';
          if (!fromQueue) this.restoreRejectedWorkspaceDraft(active);
          this.saveWorkspaceRuns();
          if (fromQueue && active.failureCode) {
            // A queued item is not a user-visible failed run: leave it in the queue and retry later.
            delete this.workspaceRuns[device]; this.saveWorkspaceRuns();
            if (this.sessionDevice === device) this.projectWorkspaceRun();
            return { retry: true, failureCode: active.failureCode };
          }
        } else active.state = 'unknown';
      } catch (error) {
        if (!this.workspaceValid(active)) return { state: 'unknown' };
        if (!accepted && [400, 401, 403, 404, 409, 422].includes(error?.status)) {
          active.state = 'rejected'; if (!fromQueue) this.restoreRejectedWorkspaceDraft(active); this.saveWorkspaceRuns();
        } else active.state = 'recovering';
      }
      if (!this.workspaceValid(active)) return { state: 'unknown' };
      if (this.sessionDevice === device) this.projectWorkspaceRun();
      if (!terminal(active.state) && active.state !== 'unknown') await this.queryWorkspaceRun(active);
      return { state: active.state, failureCode: active.failureCode || '' };
    },
    restoreRejectedWorkspaceDraft(run) {
      const draft = this.workspaceDrafts[run.device + ':' + run.childId];
      const selected = this.sessionDevice === run.device && this.sessionSelected === run.childId;
      if (draft && draft !== run.prompt || selected && this.sessionTask && this.sessionTask !== run.prompt) return;
      this.workspaceDrafts[run.device + ':' + run.childId] = run.prompt;
      if (this.sessionDevice === run.device && this.sessionSelected === run.childId) {
        this.sessionTask = run.prompt;
        if (run.operation === 'execute') {
          this.sessionSelected = run.sourceThreadId; this.workspaceComposeOpen = true;
          this.sessionDraft = { sourceThreadId: run.sourceThreadId, newThreadId: run.childId, jobId: run.jobId, cwd: run.cwd, state: 'draft' };
          this.workspacePreparedDrafts[run.device + ':' + run.sourceThreadId] = this.sessionDraft;
          this.workspacePreparedDrafts[run.device + ':' + run.childId] = this.sessionDraft;
        }
      }
      run.prompt = ''; run.historyLoaded = true;
    },
    applyWorkspaceFailure(run, status) {
      run.state = status.status;
      run.failureCode = ['session_in_use', 'request_not_submitted', 'desktop_queue_settings_unsupported'].includes(status.code) ? status.code : '';
      if (run.failureCode && run.prompt) this.restoreRejectedWorkspaceDraft(run);
      this.saveWorkspaceRuns();
      // The computer may have written a turn while the phone stopped polling; resync the open transcript.
      if (run.sourceThreadId && run.sourceThreadId === this.sessionSelected) this.scheduleWorkspaceLive(0);
    },
    upsertRunRow(run) {
      if (run.device !== this.sessionDevice) return;
      this.upsertWorkspaceChild({ newThreadId: run.childId, sourceThreadId: run.sourceThreadId,
        updatedAt: new Date(run.completedAt || run.since).toISOString() }, run.state);
    },
    async queryWorkspaceRun(run, checkStatus = false) {
      if (!this.workspaceValid(run) || run.querying) return;
      clearTimeout(run.timer); run.timer = null; run.querying = true;
      try {
        if ((checkStatus || run.state === 'unknown') && run.state !== 'queued') {
          const status = await this.workspaceCommand('status', { lookupId: run.requestId, ...(run.jobId ? { jobId: run.jobId } : {}) }, run.device);
          if (!this.workspaceValid(run)) return;
          if (status.data?.newThreadId) {
            if (run.childId && run.childId !== status.data.newThreadId) throw new Error('wrong_child');
            run.childId = status.data.newThreadId; run.sourceThreadId = status.data.sourceThreadId; run.jobId = status.data.jobId;
          }
          if (['failed', 'interrupted', 'cancelled'].includes(status.status)) { this.applyWorkspaceFailure(run, status); return; }
          if (['unknown', 'disconnected'].includes(status.status)) { run.state = 'unknown'; return; }
          if (status.status === 'completed') run.confirmedComplete = true;
          if (status.status === 'running') run.state = 'running';
        }
        const reply = await this.sessionRpc('read_session_result', { p_device: run.device, p_request: run.requestId });
        if (!this.workspaceValid(run)) return;
        if (reply?.v !== 1 || !['ready', 'pending', 'failed', 'interrupted', 'unknown', 'expired', 'unavailable'].includes(reply.status)) throw new Error('invalid_result');
        if (reply.newThreadId) {
          if (run.childId && reply.newThreadId !== run.childId || run.sourceThreadId && reply.sourceThreadId !== run.sourceThreadId) throw new Error('wrong_result');
          run.childId = reply.newThreadId; run.sourceThreadId = reply.sourceThreadId; run.jobId = reply.jobId;
        }
        if (reply.status === 'ready') {
          const remaining = Date.parse(reply.expiresAt) - Date.now();
          if (typeof reply.body !== 'string' || !reply.body || new TextEncoder().encode(reply.body).length > 16384 || !Number.isFinite(remaining) || remaining <= 0 || remaining > 16 * 60000)
            throw new Error('invalid_result_body');
          if (!run.completedAt) run.completedAt = Date.now();
          run.state = 'completed'; run.finalReply = reply.body; run.expiresAt = reply.expiresAt;
          clearTimeout(run.expiryTimer);
          run.expiryTimer = setTimeout(() => { if (this.workspaceValid(run)) { run.finalReply = ''; if (run.device === this.sessionDevice) this.projectWorkspaceRun(); } }, remaining);
          await this.completeWorkspaceRun(run);
        } else if (reply.status === 'pending' && !run.confirmedComplete) {
          // A reservation alone cannot prove that the computer received the command.
          if (run.state === 'queued') { /* still waiting in the computer queue */ }
          else if (run.state !== 'recovering') run.state = 'running';
        } else if (reply.status === 'failed') {
          run.state = 'failed';
          // A failed model turn and a refused submission need different draft handling.
          // Query only the same request; never dispatch the prompt again.
          try {
            const status = await this.workspaceCommand('status', { lookupId: run.requestId, ...(run.jobId ? { jobId: run.jobId } : {}) }, run.device);
            if (!this.workspaceValid(run)) return;
            if (status.status === 'failed') this.applyWorkspaceFailure(run, status);
          } catch { /* The terminal failure is already known; detailed reason may be unavailable. */ }
        } else if (reply.status === 'interrupted') {
          run.state = reply.status;
          if (run.sourceThreadId && run.sourceThreadId === this.sessionSelected) this.scheduleWorkspaceLive(0);
        }
        else if (run.confirmedComplete) { run.state = 'completed'; await this.completeWorkspaceRun(run); }
        else run.state = 'unknown';
        this.saveWorkspaceRuns();
      } catch { if (this.workspaceValid(run)) run.state = 'recovering'; }
      finally {
        run.querying = false;
        if (this.workspaceValid(run)) {
          this.upsertRunRow(run);
          if (this.sessionDevice === run.device) {
            this.projectWorkspaceRun();
            if (terminal(run.state)) this.workspaceComputerState = 'idle';
            if (terminal(run.state)) this.scheduleWorkspaceLive(0);
            if (terminal(run.state)) this.scheduleWorkspaceQueue(800);
          }
          if (!terminal(run.state) && run.state !== 'unknown') run.timer = setTimeout(() => this.queryWorkspaceRun(run), run.state === 'queued' ? 10000 : 3000);
        }
      }
    },
    async completeWorkspaceRun(run) {
      if (!this.workspaceValid(run)) return;
      const viewing = run.device === this.sessionDevice && (this.sessionSelected === run.childId || this.workspaceView === 'task');
      if (!viewing) { this.workspaceUnread[run.device + ':' + run.childId] = true; return; }
      this.projectWorkspaceRun();
      if (this.workspaceView === 'task') { this.workspaceMessages = this.workspaceRunHistory; this.workspaceView = 'source'; }
      this.scheduleWorkspaceLive(0);
      if (this.workspaceAtBottom) this.scrollWorkspaceBottom(); else this.workspaceNewReply = true;
    },
    async checkPhoneSession() {
      this.restoreWorkspaceRuns();
      if (this.workspaceRun) return this.queryWorkspaceRun(this.workspaceRun, true);
      if (this.workspaceServerRequest) {
        const device = this.sessionDevice, epoch = this.sessionEpoch;
        try {
          const reply = await this.workspaceCommand('status', { lookupId: this.workspaceServerRequest, ...(this.workspaceServerJob ? { jobId: this.workspaceServerJob } : {}) });
          if (device !== this.sessionDevice || epoch !== this.sessionEpoch) return;
          this.sessionStatus = ['completed', 'failed', 'interrupted', 'cancelled'].includes(reply.status)
            ? '电脑已确认上一轮结束，请刷新会话后继续。' : '电脑尚未确认上一轮结束，不会自动重发。';
          await this.refreshWorkspaceSessions();
        } catch { this.sessionStatus = '状态暂不可读取，请稍后核查。'; }
        return;
      }
      // A preparation may have lost its receipt; only query its original ID.
      await PhoneSessions.methods.checkPhoneSession.call(this);
    },
    async readPhoneResult() {
      this.restoreWorkspaceRuns();
      if (this.workspaceRun) return this.queryWorkspaceRun(this.workspaceRun);
    },
    showWorkspaceTask() {
      if (!this.workspaceRun) return;
      if (this.workspaceRun.childId) return this.openWorkspaceSession(this.workspaceRun.childId);
      this.workspaceView = 'task'; this.workspaceSidebarOpen = false;
    },
    openCompletedWorkspaceConversation() { if (this.workspaceCompletedChild) return this.openWorkspaceSession(this.workspaceCompletedChild); },
    configureWorkspace() { this.saveWorkspaceDraft(); this.workspaceSetupOpen = true; this.workspaceSidebarOpen = false; },
    async cancelPhoneSession() {
      const run = this.workspaceRun;
      if (!run || terminal(run.state)) return PhoneSessions.methods.cancelPhoneSession.call(this);
      if (run.querying) return;
      run.state = 'unknown'; clearTimeout(run.timer); run.finalReply = ''; this.projectWorkspaceRun();
      try { await this.workspaceCommand('cancel', { lookupId: run.requestId, ...(run.jobId ? { jobId: run.jobId } : {}) }, run.device); }
      catch { /* cancellation without confirmation remains unknown */ }
      this.saveWorkspaceRuns();
    },
    async changeWorkspaceCatalog(action) {
      const row = this.workspaceSelectedRow;
      if (!row || !(row.kind === 'derived' || row.parentThreadId) || this.workspaceReadBusy) return;
      const name = this.workspaceRenameText.trim();
      if (action === 'rename' && (!name || name.length > 56)) { this.sessionStatus = '名称请填写 1–56 个字符。'; return; }
      const device = this.sessionDevice, id = row.sourceThreadId, epoch = this.sessionEpoch;
      const bytes = new TextEncoder().encode(JSON.stringify({ action, id, ...(action === 'rename' ? { name } : {}) }));
      const cursor = 'workspace:' + btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
      this.workspaceReadBusy = true;
      try {
        const reply = await this.workspaceCommand('list', { cursor });
        if (device !== this.sessionDevice || epoch !== this.sessionEpoch) return;
        if (reply.status !== 'catalog_updated' || reply.data?.sourceThreadId !== id) throw new Error('catalog_refused');
        if (action === 'remove') {
          this.workspaceRemoved[device + ':' + id] = true;
          this.sessionRows = this.sessionRows.filter(item => item.sourceThreadId !== id);
          delete this.workspaceDrafts[device + ':' + id];
          if (this.sessionSelected === id) { this.workspaceReadSequence++; this.sessionSelected = ''; this.sessionPreview = null; this.sessionTask = ''; this.clearWorkspaceBody(true); }
          this.rememberWorkspace(); this.sessionStatus = '已从面板移除，电脑会话和执行记录保留。';
        } else { this.sessionRows = this.sessionRows.map(item => item.sourceThreadId === id ? { ...item, name: reply.data.name } : item); this.sessionStatus = '名称已保存到电脑。'; }
        this.workspaceRenameOpen = false;
      } catch { if (device === this.sessionDevice && epoch === this.sessionEpoch) this.sessionStatus = '修改未获确认，请刷新列表核对，不会删除电脑会话。'; }
      finally { if (device === this.sessionDevice && epoch === this.sessionEpoch) this.workspaceReadBusy = false; }
    },
    workspaceRowDetail(row) {
      const state = ({ draft: '草稿', idle: '空闲', unavailable: '暂不可用', running: '处理中', claimed: '待核查', unknown: '待核查', completed: '已完成', failed: '失败', interrupted: '已中断' })[row.state] || '';
      const date = row.updatedAt && Number.isFinite(Date.parse(row.updatedAt)) ? new Date(row.updatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
      return [state, date].filter(Boolean).join(' · ') || '点击查看正文';
    },
    afterWorkspaceRender(callback) { if (this.$nextTick) this.$nextTick(callback); else callback(); },
    workspaceScrollSnapshot() {
      const element = this.$refs?.workspaceTranscript;
      if (!element) return { top: 0, height: 0, atBottom: this.workspaceAtBottom, anchor: null, anchorTop: 0 };
      if (typeof element.getBoundingClientRect !== 'function')
        return { top: element.scrollTop || 0, height: element.scrollHeight || 0,
          atBottom: (element.scrollHeight || 0) - (element.scrollTop || 0) - (element.clientHeight || 0) < 80,
          anchor: null, anchorTop: 0 };
      const top = element.getBoundingClientRect().top;
      const anchor = typeof element.querySelectorAll === 'function'
        ? [...element.querySelectorAll('.conversation-message')].find(message => message.getBoundingClientRect().bottom > top) : null;
      return { top: element.scrollTop, height: element.scrollHeight,
        atBottom: element.scrollHeight - element.scrollTop - element.clientHeight < 80,
        anchor, anchorTop: anchor?.getBoundingClientRect().top ?? 0 };
    },
    onWorkspaceScroll() {
      this.workspaceAtBottom = this.workspaceScrollSnapshot().atBottom;
      if (this.workspaceAtBottom) this.workspaceNewReply = false;
      const element = this.$refs?.workspaceTranscript;
      if (element && this.workspaceCursor && !this.workspaceReadBusy && element.scrollTop <= 72)
        this.loadWorkspaceMessages({ older: true });
    },
    scrollWorkspaceBottom() {
      this.workspaceAtBottom = true; this.workspaceNewReply = false;
      this.afterWorkspaceRender(() => { const element = this.$refs?.workspaceTranscript; if (element) element.scrollTop = element.scrollHeight; });
    },
    resizeWorkspaceInput(event) {
      this.saveWorkspaceDraft();
      const element = event.target; element.style.height = 'auto'; element.style.height = Math.min(180, Math.max(64, element.scrollHeight)) + 'px';
    },
    async copyWorkspaceText(text) {
      try { await navigator.clipboard.writeText(text); this.workspaceCopyStatus = '已复制'; }
      catch { this.workspaceCopyStatus = '复制不可用，请长按选择正文复制。'; }
    },
    onWorkspaceBodyClick(event) {
      const button = event.target.closest?.('[data-copy-code]');
      if (button) this.copyWorkspaceText(button.parentElement.querySelector('code').textContent);
    },
    renderConversationMarkdown(value) {
      // The base renderer escapes HTML. Tables and ordered lists use the same fixed-tag policy.
      const lines = String(value ?? '').replace(/\r\n?/g, '\n').split('\n');
      const inline = text => ConversationMarkdown.inline(text);
      const blocks = []; let regular = [], fenced = false;
      const flush = () => { if (regular.length) { blocks.push(ConversationMarkdown.render(regular.join('\n'))); regular = []; } };
      const cells = line => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, '|'));
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/^\s*```/.test(line)) { fenced = !fenced; regular.push(line); continue; }
        if (fenced) { regular.push(line); continue; }
        if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1])) {
          flush(); const header = cells(line); i++;
          const rows = [];
          while (i + 1 < lines.length && lines[i + 1].includes('|') && lines[i + 1].trim()) rows.push(cells(lines[++i]));
          blocks.push('<div class="conversation-table"><table><thead><tr>' + header.map(cell => '<th>' + inline(cell) + '</th>').join('') + '</tr></thead><tbody>' +
            rows.map(row => '<tr>' + header.map((_, j) => '<td>' + inline(row[j] || '') + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>');
        } else if (/^\s*\d+[.)]\s+/.test(line)) {
          flush(); const items = [line]; while (i + 1 < lines.length && /^\s*\d+[.)]\s+/.test(lines[i + 1])) items.push(lines[++i]);
          const start = Number(items[0].trim().match(/^\d+/)[0]);
          blocks.push(`<ol start="${Number.isSafeInteger(start) ? start : 1}">` + items.map(item => '<li>' + inline(item.replace(/^\s*\d+[.)]\s+/, '')) + '</li>').join('') + '</ol>');
        } else regular.push(line);
      }
      flush();
      return blocks.join('').replace(/<pre><code>([\s\S]*?)<\/code><\/pre>/g,
        (_, code) => '<div class="conversation-code"><button type="button" data-copy-code aria-label="复制代码">复制代码</button><pre><code>' + code + '</code></pre></div>');
    },
    installWorkspaceLifecycle() {
      if (this.workspaceLifecycleReady) return;
      this.workspaceLifecycleReady = true;
      const updateViewport = () => {
        const viewport = window.visualViewport;
        const height = viewport?.height || window.innerHeight;
        document.documentElement?.style.setProperty('--workspace-viewport', height + 'px');
        const keyboard = !!viewport && window.innerHeight - viewport.height > 120;
        document.documentElement?.classList.toggle('workspace-keyboard', keyboard && this.tab === 'task');
        if (this.workspaceAtBottom) this.scrollWorkspaceBottom();
      };
      window.visualViewport?.addEventListener('resize', updateViewport);
      window.visualViewport?.addEventListener('scroll', updateViewport);
      window.addEventListener('resize', updateViewport); updateViewport();
      const resume = () => {
        if (document.visibilityState === 'hidden') { clearTimeout(this.workspaceLiveTimer); this.workspaceLiveTimer = null; return; }
        for (const run of Object.values(this.workspaceRuns)) if (!terminal(run.state)) this.queryWorkspaceRun(run, true);
        this.scheduleWorkspaceLive(0);
        this.scheduleWorkspaceQueue(0);
      };
      document.addEventListener('visibilitychange', resume); window.addEventListener('online', resume);
      const tick = () => { this.workspaceClock = Date.now(); if (this.signedIn !== false) this.workspaceClockTimer = setTimeout(tick, 1000); };
      tick();
    },
    clearWorkspaceRuntime() {
      this.stopWorkspaceLive(); this.workspaceLiveVersion = ''; this.workspaceLivePending = null;
      for (const run of Object.values(this.workspaceRuns)) { clearTimeout(run.timer); clearTimeout(run.expiryTimer); }
      clearTimeout(this.workspaceClockTimer); this.workspaceClockTimer = null;
      this.workspaceRuns = {}; this.workspaceDrafts = {}; this.workspaceUnread = {}; this.workspaceRunHistory = []; this.workspaceRemoved = {}; this.workspacePreparedDrafts = {};
      this.workspaceSentPrompt = ''; this.workspaceOwner = ''; this.workspaceReadSequence++;
      localStorage.removeItem('nc_workspace_runs');
    }
  });
})();
