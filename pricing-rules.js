// Channel pricing estimate: y = x * k + b, with model-specific k replacing the channel default.
// Pure functions only. The caller supplies hourly usage rows, effective-dated rules and the month fee.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ChannelPricing = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const DAY = 86400000;

  function time(value) {
    const parsed = value instanceof Date ? value.getTime() : Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function covered(rule, at) {
    const from = time(rule.effectiveFrom);
    const to = rule.effectiveTo ? time(rule.effectiveTo) : null;
    if (from === null || at === null) return false;
    return at >= from && (to === null || at < to);
  }

  // Model exception wins over the channel default. Rules never multiply together.
  function resolveMultiplier(rules, channelId, model, at) {
    const active = (rules || []).filter(rule => rule.channelId === channelId && covered(rule, at));
    const exact = active.filter(rule => rule.scope === 'model' &&
      typeof rule.model === 'string' && rule.model.toLowerCase() === String(model || '').toLowerCase());
    if (exact.length === 1) return { multiplier: Number(exact[0].multiplier), rule: exact[0], kind: 'model' };
    if (exact.length > 1) return { multiplier: null, rule: null, kind: 'conflict' };
    const defaults = active.filter(rule => rule.scope === 'channel');
    if (defaults.length === 1) return { multiplier: Number(defaults[0].multiplier), rule: defaults[0], kind: 'channel' };
    if (defaults.length > 1) return { multiplier: null, rule: null, kind: 'conflict' };
    return { multiplier: null, rule: null, kind: 'missing' };
  }

  /**
   * rows: [{ at, model, computedUsd, reportedUsd, priced }]
   * rules: [{ id, channelId, scope: 'channel'|'model', model, multiplier, effectiveFrom, effectiveTo }]
   * options: { channelId, fixedFeeUsd, from, to }
   */
  function estimateChannel(rows, rules, options = {}) {
    const channelId = options.channelId;
    const from = time(options.from);
    const to = options.to === undefined || options.to === null ? null : time(options.to);
    const result = {
      channelId, baselineUsd: 0, estimateUsd: 0, reportedUsd: 0, fixedFeeUsd: Number(options.fixedFeeUsd) || 0,
      rows: 0, discountedRows: 0, missingRuleRows: 0, conflictRuleRows: 0, unpricedRows: 0, unknownRows: 0, incomplete: false,
      segments: new Map()
    };
    for (const row of rows || []) {
      const at = time(row.at);
      if (at === null) { result.incomplete = true; continue; }
      if (from !== null && at < from) continue;
      if (to !== null && at >= to) continue;
      result.rows += 1;
      if (row.amountSource === 'unknown') { result.unknownRows += 1; result.incomplete = true; continue; }
      result.reportedUsd += Number(row.reportedUsd) || 0;
      if (row.priced === false) { result.unpricedRows += 1; result.incomplete = true; continue; }
      const computed = Number(row.computedUsd) || 0;
      if (computed === 0 && !Number(row.reportedUsd)) continue;
      result.baselineUsd += computed;
      const resolved = resolveMultiplier(rules, channelId, row.model, at);
      if (resolved.kind === 'missing') { result.missingRuleRows += 1; result.incomplete = true; continue; }
      if (resolved.kind === 'conflict') { result.conflictRuleRows += 1; result.incomplete = true; continue; }
      const discounted = computed * resolved.multiplier;
      result.discountedRows += 1;
      result.estimateUsd += discounted;
      const key = resolved.rule.id || resolved.kind;
      const segment = result.segments.get(key) || { ruleId: key, kind: resolved.kind, multiplier: resolved.multiplier, baselineUsd: 0, discountedUsd: 0 };
      segment.baselineUsd += computed; segment.discountedUsd += discounted;
      result.segments.set(key, segment);
    }
    result.estimateUsd += result.fixedFeeUsd;
    result.segments = [...result.segments.values()];
    return result;
  }

  /**
   * mappings: [{ channelId, deviceId?, source?, provider? }]; empty fields are wildcards.
   * Resolves a usage row to one channel; equal-specificity matches for different channels are ambiguous.
   */
  function resolveChannel(mappings, row) {
    const deviceId = row.deviceId || '';
    const source = row.source || '';
    const provider = row.provider || '';
    let best = 0; const top = [];
    for (const mapping of mappings || []) {
      if (mapping.deviceId && mapping.deviceId !== deviceId) continue;
      if (mapping.source && mapping.source !== source) continue;
      if (mapping.provider && mapping.provider !== provider) continue;
      const score = (mapping.deviceId ? 1 : 0) + (mapping.source ? 2 : 0) + (mapping.provider ? 4 : 0);
      if (score > best) { best = score; top.length = 0; }
      if (score === best) top.push(mapping);
    }
    if (!top.length) return { channelId: null, kind: 'unmapped' };
    const channels = new Set(top.map(mapping => mapping.channelId));
    if (channels.size > 1) return { channelId: null, kind: 'ambiguous' };
    return { channelId: top[0].channelId, kind: 'mapped', mapping: top[0] };
  }

  /**
   * rows: [{ at, deviceId, source, provider, model, computedUsd, reportedUsd, priced }]
   * Returns one estimate per mapped channel plus the unattributed rows, never guessing a mixture.
   */
  function summarizeChannels(rows, channels, mappings, rules, options = {}) {
    const byChannel = new Map();
    const unattributed = { baselineUsd: 0, reportedUsd: 0, rows: 0, unmappedRows: 0, ambiguousRows: 0, unknownRows: 0 };
    for (const row of rows || []) {
      const resolved = resolveChannel(mappings, row);
      if (!resolved.channelId) {
        unattributed.rows += 1;
        if (row.amountSource === 'unknown') unattributed.unknownRows += 1;
        unattributed.baselineUsd += Number(row.computedUsd) || 0;
        unattributed.reportedUsd += Number(row.reportedUsd) || 0;
        if (resolved.kind === 'ambiguous') unattributed.ambiguousRows += 1; else unattributed.unmappedRows += 1;
        continue;
      }
      if (!byChannel.has(resolved.channelId)) byChannel.set(resolved.channelId, []);
      byChannel.get(resolved.channelId).push(row);
    }
    const result = [];
    for (const channel of channels || []) {
      const channelRows = byChannel.get(channel.id) || [];
      const fee = (options.fixedFees || []).find(entry => entry.channelId === channel.id)?.amountUsd || 0;
      if (!channelRows.length && !fee) continue;
      result.push({
        channelId: channel.id, name: channel.name,
        ...estimateChannel(channelRows, rules, {
          channelId: channel.id, fixedFeeUsd: fee, from: options.from, to: options.to
        })
      });
    }
    return { channels: result, unattributed };
  }

  return { resolveMultiplier, estimateChannel, resolveChannel, summarizeChannels };
});
