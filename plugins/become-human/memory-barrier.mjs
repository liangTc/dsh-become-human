// A single correction invalidates context which might contain derived copies.
// An original utterance is independently verified against its root, hash,
// namespace and withdrawal status. It only obeys the explicit global cutoff.
// Keep older global cutoffs in force on upgrade.
export function derivedBarrier(journal,id){
  return Math.max(journal.value(id,'memoryContextBarrierAt',0),journal.value(id,'derivedContextBarrierAt',0));
}
