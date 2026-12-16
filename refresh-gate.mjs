// Local cache activity is a reason to re-read Cockpit, never a reason to ask
// the provider for another measurement. Coalesce concurrent events.
export class RefreshGate {
  constructor() {
    this.seen='';
    this.pending=false;
    this.resetDeadline=0;
    this.reason='startup';
  }
  observe(signature,now) {
    if (this.seen && signature!==this.seen) this.pending=true;
    this.seen=signature;
    if (this.resetDeadline && this.resetDeadline<=now) {
      this.pending=true;
      this.resetDeadline=0;
    }
  }
  due(now,last,{force=false,stale=false}={}) {
    const delay=force?2500:stale?5000:this.pending?3500:15000;
    if (last && now-last<delay) return false;
    this.reason=!last?'startup':force?'manual':stale?'retry':this.pending?'local-change':'heartbeat';
    this.pending=false;
    return true;
  }
  schedule(accounts,now) {
    let next=Infinity;
    for (const a of accounts) for (const k of ['hourly','weekly']) {
      const reset=a.quota?.data?.[k]?.resetAt;
      if (Number.isFinite(reset)&&reset>now) next=Math.min(next,reset);
    }
    this.resetDeadline=Number.isFinite(next)?next:0;
  }
}
