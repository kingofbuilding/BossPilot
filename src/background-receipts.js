// All processed-record writes go through the worker. A failed write never grants permission.
let receiptWrites = Promise.resolve();

function changeReceipt(job, change) {
  const operation = receiptWrites.then(async () => {
    const { processed = {} } = await chrome.storage.local.get('processed');
    const previous = Object.hasOwn(processed, job.id) ? processed[job.id] : undefined;
    const receipt = DeliveryReceipts.read(previous, job);
    const at = new Date().toISOString();
    await change(receipt, at, previous);
    receipt.revision++;
    receipt.updatedAt = at;
    const updated = { ...processed, [job.id]: receipt };
    await chrome.storage.local.set({ processed: updated });
    return receipt;
  });
  receiptWrites = operation.catch(() => {});
  return operation;
}

function saveReceiptReview(edit, job) {
  return changeReceipt(job, (record, at, previous) => {
    if (previous === undefined) throw new Error('岗位记录已移除，请重新打开回执');
    if (record.revision !== edit.revision) throw new Error('记录已更新，请重新打开回执后再保存');
    if (typeof edit.note !== 'string' || edit.note.length > 2000 ||
      ![edit.text, edit.image].every(status => DeliveryReceipts.reviews.includes(status))) {
      throw new Error('请检查核对结果与备注（最多 2000 字）');
    }
    for (const kind of ['text', 'image']) {
      if ((record[kind].review?.status || '') !== edit[kind]) {
        record[kind].review = edit[kind] ? { status: edit[kind], at } : null;
      }
    }
    if (record.note !== edit.note) {
      record.note = edit.note;
      record.noteAt = at;
    }
  });
}
