(function (root) {
  const labels = { untouched: '未尝试', skipped: '未启用', failed: '未能发送', pending: '待核对', confirmed: '已送达', missing: '未送达' };
  const reviews = ['', 'pending', 'confirmed', 'missing'];
  function part(status, evidence, at) { return { status, evidence, at }; }
  function read(value, job) {
    if (value?.version === 1) return value;
    const legacy = value !== undefined;
    const stayed = value === 'stayed';
    const status = legacy && !stayed ? 'pending' : 'untouched';
    const evidence = legacy ? (stayed ? '旧记录显示已留在此页' : '旧记录没有分项回执') : '尚未执行发送';
    const at = legacy ? null : new Date().toISOString();
    const oldContact = { sent: '旧版标记为已发送', stayed: '留在此页', unconfirmed: '旧版沟通结果待确认' };
    return {
      version: 1, id: job.id, name: job.name || '', company: job.company || '',
      revision: 0, legacy: legacy ? value : null, note: '', noteAt: null,
      contact: legacy ? (oldContact[value] || '旧版沟通记录') : '已授权网页沟通，结果待核对',
      text: part(status, evidence, at), image: part(status, evidence, at), updatedAt: at
    };
  }
  function label(part) { return labels[part.review?.status || part.status]; }
  root.DeliveryReceipts = { read, labels, label, reviews, part };
})(globalThis);
