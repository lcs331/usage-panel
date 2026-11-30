// Channel pricing page: settings state, requests and estimates, kept out of the app shell.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PricingSettings = api;
})(typeof self !== 'undefined' ? self : this, function () {
  function data() {
    return {
      pricingChannels: [],
      pricingSources: [],
      deviceProviders: [],
      deviceProvidersBusy: false,
      providerDefaultMultiplier: 0.6,
      channelNameDraft: '',
      syncStatus: { usageAt: '', providersAt: '' },
      pricingRules: [],
      pricingFees: [],
      pricingMappings: [],
      pricingSelected: '',
      pricingStatus: '',
      pricingBusy: false,
      newChannelName: '',
      pricingMultiplier: 1,
      pricingFee: 0,
      newModelName: '',
      newModelMultiplier: 1,
      newMappingDevice: '',
      newMappingSource: 'codex',
      newMappingProvider: '',
      channelEstimates: null,
      channelEstimateStatus: '',
      channelEstimateBusy: false,
      providerUsage: [],
    };
  }

  const methods = {
    async pricingRpc(path, options = {}) {
      const response = await fetch(`${SUPABASE}/rest/v1/${path}`, {
        ...options,
        headers: { ...this.headers(), Prefer: options.prefer || 'return=representation', ...(options.headers || {}) }
      });
      const text = await response.text();
      if (!response.ok) {
        let message = text;
        try { message = JSON.parse(text).message || text; } catch { /* plain text */ }
        throw new Error(`渠道计价请求失败 (${response.status})：${message}`);
      }
      return text ? JSON.parse(text) : null;
    },

    async loadChannelPricing(force = false) {
      if (!this.accessToken || (this.pricingBusy && !force)) return;
      const epoch = this.sessionEpoch;
      this.pricingBusy = true;
      try {
        const [channels, rules, fees, mappings] = await Promise.all([
          this.pricingRpc('channels?select=id,name,kind,archived_at&archived_at=is.null&order=name.asc'),
          this.pricingRpc('channel_rules?select=id,channel_id,scope,model,multiplier,effective_from,effective_to&order=effective_from.desc'),
          this.pricingRpc(`channel_fixed_fees?select=id,channel_id,month,amount_usd&month=eq.${this.pricingMonthKey}`),
          this.pricingRpc('channel_mappings?select=id,channel_id,device_id,source,provider')
        ]);
        if (epoch !== this.sessionEpoch) return;
        this.pricingChannels = channels || [];
        this.pricingRules = rules || [];
        this.pricingFees = fees || [];
        this.pricingMappings = mappings || [];
        this.pricingStatus = '';
        await this.loadDeviceProviders();
        if (!this.pricingChannels.length) await this.loadPricingSources();
        if (!this.pricingSelected || !this.pricingChannels.some(channel => channel.id === this.pricingSelected)) {
          this.pricingSelected = this.pricingChannels[0]?.id || '';
        }
        this.applyPricingSelection();
      } catch (exception) {
        if (epoch === this.sessionEpoch) this.pricingStatus = exception.message;
      } finally {
        if (epoch === this.sessionEpoch) this.pricingBusy = false;
      }
    },

    openChannelRule(channelId, scope, model = null) {
      return this.pricingRules.find(rule => rule.channel_id === channelId && rule.scope === scope && !rule.effective_to &&
        (scope === 'channel' || String(rule.model || '').toLowerCase() === String(model || '').toLowerCase())) || null;
    },

    currentChannelRule(channelId) {
      const now = Date.now();
      return this.pricingRules.find(rule => rule.channel_id === channelId && rule.scope === 'channel' &&
        Date.parse(rule.effective_from) <= now && (!rule.effective_to || Date.parse(rule.effective_to) > now)) || null;
    },

    applyPricingSelection() {
      const rule = this.currentChannelRule(this.pricingSelected);
      this.pricingMultiplier = rule ? Number(rule.multiplier) : 1;
      const fee = this.pricingFees.find(entry => entry.channel_id === this.pricingSelected);
      this.pricingFee = fee ? Number(fee.amount_usd) : 0;
    },

    selectPricingChannel(id) {
      this.pricingSelected = id;
      this.applyPricingSelection();
    },

    async loadDeviceProviders() {
      try {
        const filter = this.sessionDevice ? `&device_id=eq.${this.sessionDevice}` : '';
        this.deviceProviders = await this.pricingRpc(`device_providers?select=app_type,provider_id,name,is_current,has_key,cost_multiplier&order=app_type.asc,name.asc${filter}`) || [];
      } catch { this.deviceProviders = []; }
    },

    providerKeyCount() {
      return this.deviceProviders.filter(provider => provider.has_key).length;
    },

    async loadSyncStatus() {
      const device = this.primaryDevice?.id || this.sessionDevice;
      if (!device || !this.accessToken) return;
      try {
        const [usage, providers] = await Promise.all([
          this.pricingRpc(`usage_samples?select=bucket_start&device_id=eq.${encodeURIComponent(device)}&order=bucket_start.desc&limit=1`),
          this.pricingRpc(`device_providers?select=updated_at&device_id=eq.${encodeURIComponent(device)}&order=updated_at.desc&limit=1`)
        ]);
        this.syncStatus = { usageAt: usage?.[0]?.bucket_start || '', providersAt: providers?.[0]?.updated_at || '' };
      } catch { this.syncStatus = { usageAt: '', providersAt: '' }; }
    },

    async applyDefaultMultiplierToProviders() {
      const multiplier = Number(this.providerDefaultMultiplier);
      if (!Number.isFinite(multiplier) || multiplier < 0) { this.pricingStatus = '请输入不小于 0 的默认倍率。'; return; }
      const unmapped = this.deviceProviders.filter(provider => !this.pricingMappings.some(mapping =>
        (mapping.device_id || '') === (this.sessionDevice || '') && (mapping.provider || '') === (provider.name || '')));
      if (!unmapped.length) { this.pricingStatus = '所有供应商都已经有关联渠道。'; return; }
      this.pricingBusy = true; this.pricingStatus = '';
      let created = 0;
      try {
        for (const provider of unmapped) {
          const base = `${this.deviceNameById(this.sessionDevice)} · ${provider.name}`.trim().slice(0, 76);
          let name = base, sequence = 2;
          while (this.pricingChannels.some(channel => channel.name === name)) name = `${base} (${sequence++})`.slice(0, 80);
          const row = await this.pricingRpc('channels', { method: 'POST', body: JSON.stringify({ owner: this.userId(), name, kind: 'device' }) });
          const channelId = row?.[0]?.id;
          if (!channelId) continue;
          await this.pricingRpc('channel_mappings', { method: 'POST', body: JSON.stringify({
            owner: this.userId(), channel_id: channelId, device_id: this.sessionDevice || null,
            source: 'codex', provider: provider.name || ''
          }) });
          await this.pricingRpc('channel_rules', { method: 'POST', body: JSON.stringify({
            owner: this.userId(), channel_id: channelId, scope: 'channel', model: null,
            multiplier, effective_from: this.pricingEffectiveFrom()
          }) });
          created += 1;
        }
        await this.loadChannelPricing(true);
        this.pricingStatus = `已为 ${created} 个未配置供应商建立渠道，倍率 ${multiplier} 从下一个整点生效。`;
      } catch (exception) { this.pricingStatus = exception.message; }
      finally { this.pricingBusy = false; }
    },

    async renameChannel() {
      const channelId = this.pricingSelected;
      const name = this.channelNameDraft.trim();
      if (!channelId || !name) { this.pricingStatus = '请填写新的渠道名称。'; return; }
      this.pricingBusy = true; this.pricingStatus = '';
      try {
        await this.pricingRpc(`channels?id=eq.${channelId}`, { method: 'PATCH', body: JSON.stringify({ name }) });
        this.channelNameDraft = '';
        this.pricingStatus = '渠道名称已更新。';
        await this.loadChannelPricing(true);
      } catch (exception) { this.pricingStatus = exception.message; }
      finally { this.pricingBusy = false; }
    },

    async archiveChannel() {
      const channelId = this.pricingSelected;
      if (!channelId) return;
      this.pricingBusy = true; this.pricingStatus = '';
      try {
        await this.pricingRpc(`channels?id=eq.${channelId}`, { method: 'PATCH', body: JSON.stringify({ archived_at: new Date().toISOString() }) });
        this.pricingSelected = '';
        this.pricingStatus = '渠道已归档；历史估算与规则保留。';
        await this.loadChannelPricing(true);
      } catch (exception) { this.pricingStatus = exception.message; }
      finally { this.pricingBusy = false; }
    },

    async refreshDeviceProviders() {
      if (this.deviceProvidersBusy) return;
      this.deviceProvidersBusy = true; this.pricingStatus = '';
      try {
        const reply = await this.workspaceCommand('providers_sync', {});
        const providers = Array.isArray(reply?.data?.providers) ? reply.data.providers : null;
        if (reply?.status !== 'providers' || !providers) throw new Error('电脑未返回供应商列表，请稍后重试。');
        const rows = providers.map(provider => ({
          owner: this.userId(), device_id: this.sessionDevice,
          app_type: String(provider.app_type || '').slice(0, 20),
          provider_id: String(provider.provider_id || '').slice(0, 120),
          name: String(provider.name || '').slice(0, 80),
          is_current: provider.is_current === true, has_key: provider.has_key === true,
          cost_multiplier: Number.isFinite(Number(provider.cost_multiplier)) ? Number(provider.cost_multiplier) : 1,
          website_url: String(provider.website_url || '').slice(0, 300),
          notes: String(provider.notes || '').slice(0, 300),
          category: String(provider.category || '').slice(0, 40),
          updated_at: new Date().toISOString()
        }));
        if (rows.length) {
          await this.pricingRpc('device_providers?on_conflict=device_id,app_type,provider_id', {
            method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: JSON.stringify(rows)
          });
        }
        await this.loadDeviceProviders();
        this.pricingStatus = `已从电脑同步 ${rows.length} 个供应商。`;
      } catch (exception) { this.pricingStatus = exception.message; }
      finally { this.deviceProvidersBusy = false; }
    },

    providerInitial(name) {
      return String(name || '?').trim().slice(0, 1).toUpperCase();
    },

    isOfficialProvider(provider) {
      return /official|官方/i.test(provider.name || '') || /(^|-)official$/i.test(provider.provider_id || '');
    },

    providerSubtitle(provider) {
      if (provider.website_url) return provider.website_url;
      if (provider.notes) return provider.notes;
      return provider.has_key ? '已保存 Key，可用于当前会话' : '未保存 Key，需要先在 CC Switch 中配置';
    },

    async createChannelFromProvider(provider) {
      const existing = this.pricingMappings.find(mapping => (mapping.device_id || '') === (this.sessionDevice || '') &&
        (mapping.provider || '') === (provider.name || ''));
      if (existing) {
        this.selectPricingChannel(existing.channel_id);
        this.pricingStatus = '这个供应商已关联到现有渠道，直接修改倍率即可。';
        return;
      }
      const base = `${this.deviceNameById(this.sessionDevice)} · ${provider.name}`.trim().slice(0, 76);
      let name = base, sequence = 2;
      while (this.pricingChannels.some(channel => channel.name === name)) name = `${base} (${sequence++})`.slice(0, 80);
      this.pricingBusy = true; this.pricingStatus = '';
      try {
        const created = await this.pricingRpc('channels', { method: 'POST', body: JSON.stringify({ owner: this.userId(), name, kind: 'device' }) });
        const channelId = created?.[0]?.id;
        if (!channelId) throw new Error('渠道创建未返回 ID，请重试。');
        await this.pricingRpc('channel_mappings', { method: 'POST', body: JSON.stringify({
          owner: this.userId(), channel_id: channelId, device_id: this.sessionDevice || null,
          source: 'codex', provider: provider.name || ''
        }) });
        this.pricingSelected = channelId;
        this.pricingStatus = '已为该供应商创建渠道并关联，设置倍率后参与估算。';
        await this.loadChannelPricing(true);
      } catch (exception) { this.pricingStatus = exception.message; }
      finally { this.pricingBusy = false; }
    },

    pricingSourceLabel(source) {
      const device = this.deviceNameById(source.deviceId);
      const origin = [source.provider, source.source].filter(Boolean).join(' / ') || '未知来源';
      return `${device} · ${origin}`;
    },

    async loadPricingSources() {
      const epoch = this.sessionEpoch;
      const from = `${this.pricingMonthKey}T00:00:00+08:00`;
      const rows = await this.pricingRpc(`usage_samples?select=device_id,source,provider,cost_usd,amount_source&bucket_start=gte.${encodeURIComponent(new Date(from).toISOString())}&limit=20000`);
      if (epoch !== this.sessionEpoch) return;
      const groups = new Map();
      for (const row of rows || []) {
        const key = `${row.device_id || ''}|${row.source || ''}|${row.provider || ''}`;
        const group = groups.get(key) || { key, deviceId: row.device_id || '', source: row.source || '', provider: row.provider || '', samples: 0, amountUsd: 0 };
        group.samples += 1;
        if (row.amount_source === 'computed' || row.amount_source === 'reported') group.amountUsd += Number(row.cost_usd) || 0;
        groups.set(key, group);
      }
      this.pricingSources = [...groups.values()].sort((a, b) => b.samples - a.samples).slice(0, 12);
    },

    async createChannelFromSource(source) {
      const existing = this.pricingMappings.find(mapping => (mapping.device_id || '') === (source.deviceId || '') &&
        (mapping.source || '') === (source.source || '') && (mapping.provider || '') === (source.provider || ''));
      if (existing) {
        this.selectPricingChannel(existing.channel_id);
        this.pricingStatus = '这个来源已关联到现有渠道，直接修改倍率即可。';
        return;
      }
      const base = `${this.deviceNameById(source.deviceId)} · ${source.provider || source.source || '来源'}`.trim().slice(0, 76);
      let name = base, sequence = 2;
      while (this.pricingChannels.some(channel => channel.name === name)) name = `${base} (${sequence++})`.slice(0, 80);
      this.pricingBusy = true; this.pricingStatus = '';
      try {
        const created = await this.pricingRpc('channels', { method: 'POST', body: JSON.stringify({ owner: this.userId(), name, kind: 'device' }) });
        const channelId = created?.[0]?.id;
        if (!channelId) throw new Error('渠道创建未返回 ID，请重试。');
        await this.pricingRpc('channel_mappings', { method: 'POST', body: JSON.stringify({
          owner: this.userId(), channel_id: channelId, device_id: source.deviceId || null,
          source: source.source || '', provider: source.provider || ''
        }) });
        this.pricingSelected = channelId;
        this.pricingStatus = '已为该来源创建渠道并建立关联，设置倍率后参与估算。';
        await this.loadChannelPricing(true);
      } catch (exception) { this.pricingStatus = exception.message; }
      finally { this.pricingBusy = false; }
    },

    pricingEffectiveFrom() {
      const next = new Date();
      next.setMinutes(0, 0, 0);
      next.setHours(next.getHours() + 1);
      return next.toISOString();
    },

    async createChannel() {
      const name = this.newChannelName.trim();
      if (!name) { this.pricingStatus = '请先填写渠道名称。'; return; }
      this.pricingBusy = true; this.pricingStatus = '';
      try {
        const created = await this.pricingRpc('channels', { method: 'POST', body: JSON.stringify({ owner: this.userId(), name, kind: 'device' }) });
        this.newChannelName = '';
        if (created?.[0]?.id) this.pricingSelected = created[0].id;
        this.pricingStatus = '渠道已创建；保存倍率并关联电脑后才会参与估算。';
        await this.loadChannelPricing(true);
      } catch (exception) { this.pricingStatus = exception.message; }
      finally { this.pricingBusy = false; }
    },

    async saveChannelMultiplier() {
      const channelId = this.pricingSelected;
      const multiplier = Number(this.pricingMultiplier);
      if (!channelId || !Number.isFinite(multiplier) || multiplier < 0) { this.pricingStatus = '请输入不小于 0 的倍率。'; return; }
      this.pricingBusy = true; this.pricingStatus = '';
      try {
        const from = this.pricingEffectiveFrom();
        const open = this.openChannelRule(channelId, 'channel');
        if (open && Date.parse(open.effective_from) >= Date.now()) {
          await this.pricingRpc(`channel_rules?id=eq.${open.id}`, { method: 'PATCH', body: JSON.stringify({ multiplier }) });
        } else {
          if (open) await this.pricingRpc(`channel_rules?id=eq.${open.id}`, { method: 'PATCH', body: JSON.stringify({ effective_to: from }) });
          await this.pricingRpc('channel_rules', { method: 'POST', body: JSON.stringify({
            owner: this.userId(), channel_id: channelId, scope: 'channel', model: null, multiplier, effective_from: from }) });
        }
        this.pricingStatus = `倍率已保存，从 ${this.formatCheckTime(from)} 起生效；旧规则保留为历史。`;
        await this.loadChannelPricing(true);
      } catch (exception) { this.pricingStatus = exception.message; }
      finally { this.pricingBusy = false; }
    },

    async saveChannelFee() {
      const channelId = this.pricingSelected;
      const amount = Number(this.pricingFee);
      if (!channelId || !Number.isFinite(amount) || amount < 0) { this.pricingStatus = '请输入不小于 0 的月固定费。'; return; }
      this.pricingBusy = true; this.pricingStatus = '';
      try {
        await this.pricingRpc('channel_fixed_fees?on_conflict=channel_id,month', {
          method: 'POST', prefer: 'resolution=merge-duplicates,return=representation',
          body: JSON.stringify({ owner: this.userId(), channel_id: channelId, month: this.pricingMonthKey, amount_usd: amount })
        });
        this.pricingStatus = `${this.pricingMonthLabel}固定费已保存；同渠道当月只计一次。`;
        await this.loadChannelPricing(true);
      } catch (exception) { this.pricingStatus = exception.message; }
      finally { this.pricingBusy = false; }
    },

    async addModelRule() {
      const channelId = this.pricingSelected;
      const model = this.newModelName.trim();
      const multiplier = Number(this.newModelMultiplier);
      if (!channelId || !model) { this.pricingStatus = '请填写精确模型名。'; return; }
      if (!Number.isFinite(multiplier) || multiplier < 0) { this.pricingStatus = '请输入不小于 0 的例外倍率。'; return; }
      this.pricingBusy = true; this.pricingStatus = '';
      try {
        const from = this.pricingEffectiveFrom();
        const open = this.openChannelRule(channelId, 'model', model);
        if (open && Date.parse(open.effective_from) >= Date.now()) {
          await this.pricingRpc(`channel_rules?id=eq.${open.id}`, { method: 'PATCH', body: JSON.stringify({ multiplier }) });
        } else {
          if (open) await this.pricingRpc(`channel_rules?id=eq.${open.id}`, { method: 'PATCH', body: JSON.stringify({ effective_to: from }) });
          await this.pricingRpc('channel_rules', { method: 'POST', body: JSON.stringify({
            owner: this.userId(), channel_id: channelId, scope: 'model', model, multiplier, effective_from: from }) });
        }
        this.newModelName = ''; this.newModelMultiplier = 1;
        this.pricingStatus = '模型例外已保存；它替代渠道默认倍率，不与默认倍率相乘。';
        await this.loadChannelPricing(true);
      } catch (exception) { this.pricingStatus = exception.message; }
      finally { this.pricingBusy = false; }
    },

    deviceNameById(id) {
      if (!id) return '任意电脑';
      return this.devices.find(device => device.id === id)?.name || '未命名电脑';
    },

    async addChannelMapping() {
      const channelId = this.pricingSelected;
      if (!channelId) return;
      this.pricingBusy = true; this.pricingStatus = '';
      try {
        await this.pricingRpc('channel_mappings', { method: 'POST', body: JSON.stringify({
          owner: this.userId(),
          channel_id: channelId,
          device_id: this.newMappingDevice || null,
          source: this.newMappingSource,
          provider: this.newMappingProvider.trim()
        }) });
        this.pricingStatus = '关联已添加；新上报的用量会按该渠道估算。';
        await this.loadChannelPricing(true);
      } catch (exception) { this.pricingStatus = exception.message; }
      finally { this.pricingBusy = false; }
    },

    async removeChannelMapping(mapping) {
      this.pricingBusy = true; this.pricingStatus = '';
      try {
        await this.pricingRpc(`channel_mappings?id=eq.${mapping.id}`, { method: 'DELETE', prefer: 'return=minimal' });
        this.pricingStatus = '关联已移除；历史估算不会改写。';
        await this.loadChannelPricing(true);
      } catch (exception) { this.pricingStatus = exception.message; }
      finally { this.pricingBusy = false; }
    },

    async closeChannelRule(rule) {
      this.pricingBusy = true; this.pricingStatus = '';
      try {
        if (Date.parse(rule.effective_from) >= Date.now()) {
          await this.pricingRpc(`channel_rules?id=eq.${rule.id}`, { method: 'DELETE', prefer: 'return=minimal' });
        } else {
          await this.pricingRpc(`channel_rules?id=eq.${rule.id}`, { method: 'PATCH', body: JSON.stringify({ effective_to: new Date().toISOString() }) });
        }
        this.pricingStatus = '规则已停用，历史保持不变。';
        await this.loadChannelPricing(true);
      } catch (exception) { this.pricingStatus = exception.message; }
      finally { this.pricingBusy = false; }
    },

    async loadChannelEstimates() {
      if (!this.accessToken || this.channelEstimateBusy) return;
      if (typeof ChannelPricing === 'undefined') { this.channelEstimateStatus = '计价脚本未加载，请刷新页面。'; return; }
      this.channelEstimateBusy = true; this.channelEstimateStatus = '';
      const epoch = this.sessionEpoch;
      try {
        if (!this.pricingChannels.length) await this.loadChannelPricing(true);
        if (epoch !== this.sessionEpoch) return;
        if (!this.pricingChannels.length) {
          this.channelEstimateStatus = '还没有配置渠道；先在设置里新建渠道、设置倍率并关联电脑。';
          return;
        }
        const from = `${this.pricingMonthKey}T00:00:00+08:00`;
        const samples = await this.pricingRpc(`usage_samples?select=bucket_start,device_id,source,provider,cc_provider,model,cost_usd,priced,amount_source,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens&bucket_start=gte.${encodeURIComponent(new Date(from).toISOString())}&order=bucket_start.asc&limit=20000`);
        if (epoch !== this.sessionEpoch) return;
        const rows = (samples || []).map(row => ({
          at: row.bucket_start, deviceId: row.device_id, source: row.source, provider: row.cc_provider || row.provider,
          model: row.model,
          computedUsd: row.amount_source === 'computed' ? Number(row.cost_usd) || 0 : 0,
          reportedUsd: row.amount_source === 'reported' ? Number(row.cost_usd) || 0 : 0,
          amountSource: row.amount_source || 'unknown',
          priced: row.priced !== false,
          ccProvider: row.cc_provider || '',
          tokens: (Number(row.input_tokens) || 0) + (Number(row.output_tokens) || 0) +
            (Number(row.cache_read_tokens) || 0) + (Number(row.cache_write_tokens) || 0)
        }));
        const groups = new Map();
        for (const row of rows) {
          const name = row.ccProvider || '未归属（历史或无标记）';
          const group = groups.get(name) || { name, rows: 0, costUsd: 0, tokens: 0, unpriced: 0 };
          group.rows += 1; group.costUsd += row.computedUsd + row.reportedUsd; group.tokens += row.tokens;
          if (row.priced === false) group.unpriced += 1;
          groups.set(name, group);
        }
        this.providerUsage = [...groups.values()].sort((a, b) => b.costUsd - a.costUsd);
        const fees = this.pricingFees.map(fee => ({ channelId: fee.channel_id, amountUsd: Number(fee.amount_usd) || 0 }));
        const rules = this.pricingRules.map(rule => ({
          id: rule.id, channelId: rule.channel_id, scope: rule.scope, model: rule.model, multiplier: Number(rule.multiplier),
          effectiveFrom: rule.effective_from, effectiveTo: rule.effective_to
        }));
        const mappings = this.pricingMappings.map(mapping => ({
          channelId: mapping.channel_id, deviceId: mapping.device_id, source: mapping.source, provider: mapping.provider
        }));
        const channels = this.pricingChannels.map(channel => ({ id: channel.id, name: channel.name }));
        this.channelEstimates = ChannelPricing.summarizeChannels(rows, channels, mappings, rules, { fixedFees: fees, from });
      } catch (exception) {
        if (epoch === this.sessionEpoch) this.channelEstimateStatus = exception.message;
      } finally {
        if (epoch === this.sessionEpoch) this.channelEstimateBusy = false;
      }
    },

  };

  const computed = {
    pricingMonthKey() {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit' }).formatToParts(new Date());
      const year = parts.find(part => part.type === 'year')?.value || '2026';
      const month = parts.find(part => part.type === 'month')?.value || '01';
      return `${year}-${month}-01`;
    },

    pricingMonthLabel() {
      const key = this.pricingMonthKey;
      return `${key.slice(0, 4)} 年 ${Number(key.slice(5, 7))} 月`;
    },

    pricingModelRules() {
      const now = Date.now();
      return this.pricingRules.filter(rule => rule.channel_id === this.pricingSelected && rule.scope === 'model' &&
        Date.parse(rule.effective_from) <= now && (!rule.effective_to || Date.parse(rule.effective_to) > now));
    },

    channelMappingsForSelected() {
      return this.pricingMappings.filter(mapping => mapping.channel_id === this.pricingSelected);
    },

    channelUnknownRows() {
      if (!this.channelEstimates) return 0;
      const channels = this.channelEstimates.channels || [];
      return channels.reduce((sum, channel) => sum + (channel.unknownRows || 0), 0) +
        ((this.channelEstimates.unattributed && this.channelEstimates.unattributed.unknownRows) || 0);
    },

    pricingPreview() {
      const multiplier = Number(this.pricingMultiplier) || 0;
      const fee = Number(this.pricingFee) || 0;
      const estimate = 100 * multiplier + fee;
      return Number.isFinite(estimate) ? estimate.toFixed(2) : '0.00';
    }
  };

  return { data, methods, computed };
});
