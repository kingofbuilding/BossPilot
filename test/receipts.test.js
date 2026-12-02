const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = file => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');
const job = { id: 'job123', name: '设计', company: '测试公司', searchCity: 'test', searchMode: 'intern' };

function fixture(data = {}) {
  const ctx = vm.createContext({
    chrome: { storage: { local: {
      async get(key) { return structuredClone({ [key]: data[key] }); },
      async set(values) { Object.assign(data, structuredClone(values)); }
    } } },
    publish() {}, state: {}, settings: { sendsImage: cfg => cfg.sendResumeImage === true, greetingError: () => null },
    sleep: async () => {}, waitIfPaused: async () => {}, assertDeliveryTime() {}, resolveCity: () => ({ code: 'test' }),
    JobFilters: { screeningMode: () => 'intern', deliveryRejection: () => '' },
    getCfg: async () => structuredClone(data.config), job, sender: { tab: { id: 5 } }
  });
  for (const file of ['receipts.js', 'background-receipts.js', 'background-deliver.js']) {
    vm.runInContext(source(file), ctx);
  }
  const run = code => vm.runInContext(code, ctx);
  run("activeDelivery = { tabId: 5, id: job.id, job, cityCode: 'test', mode: 'intern', action: 'GO_CHAT', expiresAt: 42 }");
  return { data, run };
}

test('legacy entries retain their original outcome without fabricating channel receipts', () => {
  const { run } = fixture();
  for (const old of ['sent', 'stayed', 'unconfirmed', true]) {
    const rec = run('DeliveryReceipts.read(' + JSON.stringify(old) + ', job)');
    assert.equal(rec.legacy, old);
    assert.equal(rec.text.status, old === 'stayed' ? 'untouched' : 'pending');
    assert.equal(rec.image.status, rec.text.status);
    assert.equal(rec.text.at, null);
  }
});

test('reserve contact and each channel durably before permission, including partial disconnect', async () => {
  const { data, run } = fixture({ config: { sendResumeImage: true, resumeImage: 'latest' } });
  await run("checkBeforeAction(job, sender, 42, 'contact')");
  assert.equal(data.processed.job123.text.status, 'untouched');
  run("activeDelivery.action = 'image'");
  const permit = await run("authorizePart(job, sender, 42, 'image')");
  assert.equal(permit.image, 'latest');
  assert.equal(data.processed.job123.image.status, 'pending');
  assert.ok(data.processed.job123.image.at);
  await assert.rejects(run("authorizePart(job, sender, 42, 'image')"));
  assert.equal(data.processed.job123.text.status, 'untouched');
  const restarted = fixture(data);
  await assert.rejects(restarted.run("checkBeforeAction(job, sender, 42, 'contact')"));
});

test('revoked image consent and stale greeting stop at the action boundary', async () => {
  const { data, run } = fixture({ config: { sendResumeImage: false, resumeImage: 'private', greetingMode: 'fixed', fixedGreeting: 'new' } });
  await run("checkBeforeAction(job, sender, 42, 'contact')");
  run("activeDelivery.action = 'image'");
  const permit = await run("authorizePart(job, sender, 42, 'image')");
  assert.equal(permit.skipped, true);
  assert.equal(permit.image, undefined);
  assert.equal(data.processed.job123.image.status, 'skipped');
  run("activeDelivery.action = 'text'; activeDelivery.draftCfg = { greetingMode: 'fixed', fixedGreeting: 'old' }");
  await assert.rejects(run("authorizePart(job, sender, 42, 'text')"));
  assert.notEqual(data.processed.job123.text.status, 'confirmed');
});

test('manual notes and corrections preserve original evidence and protect stale editors', async () => {
  const { data, run } = fixture({ processed: { job123: 'sent' } });
  await run("saveReceiptReview({jobId: job.id, revision: 0, text: 'confirmed', image: '', note: '招聘方已回复'}, job)");
  const rec = data.processed.job123;
  assert.equal(rec.text.status, 'pending');
  assert.equal(rec.text.review.status, 'confirmed');
  assert.ok(rec.text.review.at);
  assert.equal(rec.note, '招聘方已回复');
  assert.equal(rec.legacy, 'sent');
  await assert.rejects(run("saveReceiptReview({jobId: job.id, revision: 0, text: '', image: '', note: ''}, job)"));
  assert.equal(data.processed.job123.note, '招聘方已回复');
});
for (const [name, before, result, expectedText] of [
  ['page submission', true, { success: true }, 'pending'],
  ['text error before permission', false, { error: '缺少输入框' }, 'failed'],
  ['timeout after permission', true, { timedOut: true, error: '超时' }, 'pending'],
  ['disconnect after permission', true, { disconnected: true, error: '页面连接中断' }, 'pending']
]) {
  test('persist image independently of ' + name, async () => {
    const { data, run } = fixture({ config: {
      sendResumeImage: true, resumeImage: 'photo', greetingMode: 'fixed', fixedGreeting: '你好'
    } });
    await run("checkBeforeAction(job, sender, 42, 'contact')");
    run(`
      sendDeliveryAction = async message => {
        activeDelivery.action = message.part;
        if (message.part === 'image' || ${before}) await authorizePart(job, sender, 42, message.part);
        return message.part === 'image' ? { success: true } : ${JSON.stringify(result)};
      };
    `);
    await run('deliverChatParts(job, job, "")');
    const rec = data.processed.job123;
    assert.equal(rec.image.status, 'pending');
    assert.match(rec.image.evidence, /触发上传/);
    assert.equal(rec.text.status, expectedText);
    assert.ok(rec.text.at && rec.image.at);
    assert.doesNotMatch(JSON.stringify(rec), /photo|你好/);
  });
}

test('no dispatch when contact reservation cannot be persisted', async () => {
  const { data, run } = fixture({ config: {} });
  run("chrome.storage.local.set = async () => { throw Error('存储失败') }");
  await assert.rejects(run("checkBeforeAction(job, sender, 42, 'contact')"), /存储失败/);
  assert.equal(run('activeDelivery.checked'), undefined);
  assert.equal(data.processed, undefined);
});

test('explicit consent required independently of having a saved image', () => {
  const context = vm.createContext({ JobFilters: { fields: [] } });
  vm.runInContext(source('settings.js'), context);
  assert.equal(context.JobCopilotSettings.sendsImage({ resumeImage: 'old' }), false);
  assert.equal(context.JobCopilotSettings.sendsImage({ sendResumeImage: false, resumeImage: 'old' }), false);
});

test('latest saved attachment is returned even when replaced during authorization', async () => {
  const { run } = fixture({ config: { sendResumeImage: true, resumeImage: 'older' } });
  await run("checkBeforeAction(job, sender, 42, 'contact')");
  const permit = await run(`
    activeDelivery.action = 'image';
    let reads = 0;
    getCfg = async () => ({ sendResumeImage: true, resumeImage: ++reads === 1 ? 'older' : 'newest' });
    authorizePart(job, sender, 42, 'image')
  `);
  assert.equal(permit.image, 'newest');
});
test('the same contact command cannot authorize repeated clicks in one session', async () => {
  const { run } = fixture({ config: {} });
  await run("checkBeforeAction(job, sender, 42, 'contact')");
  await assert.rejects(run("checkBeforeAction(job, sender, 42, 'contact')"));
  await run("checkBeforeAction(job, sender, 42, 'continue')");
  await assert.rejects(run("checkBeforeAction(job, sender, 42, 'continue')"));
});

test('a lost revoke reply keeps the durable skipped-image receipt', async () => {
  const { data, run } = fixture({ config: {
    sendResumeImage: true, resumeImage: 'photo', greetingMode: 'fixed', fixedGreeting: '你好'
  } });
  await run("checkBeforeAction(job, sender, 42, 'contact')");
  run(`
    sendDeliveryAction = async message => {
      activeDelivery.action = message.part;
      const previousGet = getCfg;
      getCfg = async () => ({ ...(await previousGet()), sendResumeImage: false });
      await authorizePart(job, sender, 42, message.part);
      return { success: false, disconnected: true, error: '页面连接中断' };
    };
  `);
  const result = await run('deliverChatParts(job, job, "")');
  assert.equal(result.success, false);
  const receipt = data.processed.job123;
  assert.equal(receipt.image.status, 'skipped');
  assert.match(receipt.image.evidence, /开关已关闭/);
  assert.equal(receipt.text.status, 'untouched');
});
