<script lang="ts">
  // Settings → Sereus: this browser as a device of the user's cadre. Spec: design/specs/web/screens/sereus.md.
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { USE_OPTIMYSTIC } from '$lib/config';
  import { initializeAppData } from '$lib/stores/app-init';
  import { notifyError, notifySuccess } from '$lib/stores/notifications';
  import type { DeviceState } from '$lib/data/production/cadre';
  import type { CadreMachine, CadreOwnerKey } from '@serfab/cadre-core';

  type Cadre = typeof import('$lib/data/production/cadre').webCadreService;
  let cadre = $state<Cadre | null>(null);
  let device = $state<DeviceState>({ status: 'stopped', owner: false, relays: [] });
  let machines = $state<CadreMachine[]>([]);
  let ownerKeys = $state<CadreOwnerKey[]>([]);
  let busy = $state<string | null>(null);
  let invitationText = $state('');
  let joinError = $state<string | null>(null);
  let invitation = $state<{ encoded: string; reach: string } | null>(null);
  let relayInput = $state('');
  let invitationQr = $state<string | null>(null);
  let joinAbort: AbortController | null = null;
  let exported = $state<string | null>(null);
  let exportPassphrase = $state('');
  let importText = $state('');
  let importPassphrase = $state('');

  // A browser can't listen: another member, or a relay, has to be reachable for an invitation to be redeemable.
  const reachable = $derived(machines.length > 1 || device.relays.length > 0);
  const short = (id?: string) => (id ? `${id.slice(0, 8)}…${id.slice(-6)}` : '—');
  const ago = (ms: number | null) => {
    if (!ms) return '—';
    const s = Math.round((Date.now() - ms) / 1000);
    return s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
  };
  const statusText: Record<string, string> = {
    'not-set-up': 'Not set up', stopped: 'Stopped', starting: 'Starting…', joining: 'Joining…', running: 'Online',
    removed: 'Removed from the cadre', failed: 'Offline',
  };

  onMount(() => {
    if (!USE_OPTIMYSTIC) return;
    let unsubscribe = () => {};
    (async () => {
      const mod = await import('$lib/data/production/cadre');
      cadre = mod.webCadreService;
      unsubscribe = cadre.device.subscribe((d) => { device = d; });
      if (await cadre.isSetUp()) {
        await cadre.ensureStarted().catch((e) => notifyError(e, 'Sereus could not start'));
        await refreshLists();
      }
    })();
    return () => unsubscribe();
  });

  async function refreshLists() {
    if (!cadre) return;
    try {
      [machines, ownerKeys] = await Promise.all([cadre.machines(), cadre.ownerKeys()]);
    } catch (e) {
      notifyError(e, 'Could not read your cadre');
    }
  }

  async function startNewBooks() {
    if (!cadre) return;
    busy = 'Creating your cadre and books…';
    try {
      await cadre.foundBooks();
      await initializeAppData(); // seeds the new books' catalog (this session founded them)
      notifySuccess('New books started on this browser. Consider adding an always-on device to your cadre.');
      goto('/');
    } catch (e) {
      notifyError(e, 'Could not start new books');
    } finally {
      busy = null;
    }
  }

  const SPENT = 'This invitation has expired or was already used. Ask your other device for a new one (bonum invite-device).';
  const UNREACHABLE = "Couldn't reach your device. It must be online (bonum serve) and reachable from this browser.";
  const TRY_AGAIN = 'Your device could not answer just now. Try again in a moment.';
  /** cadre-core's invitation refusals (CadreInviteRejectedError.code), as the reference app words them. */
  const REJECTION_TEXT: Record<string, string> = {
    'invite-spent': SPENT,
    'invite-invalid': 'This invitation is not valid for this browser. Ask your other device for a new one.',
    'party-mismatch': 'This invitation is for a different cadre than the one this browser belongs to.',
    'issuer-unknown': "Your device doesn't know the owner who issued this invitation yet. Try again shortly.",
    'control-data-unreachable': "Your device can't read part of your cadre's records. Try again when another of your devices is online.",
  };

  /** What a failed join means for the person, and what to do next. Matched by name, so this page needn't load cadre-core. */
  function explainJoinError(e: unknown): string {
    const err = e as { name?: string; code?: string; message?: string; phase?: string };
    if (err.name === 'CadreInviteRejectedError') return REJECTION_TEXT[err.code ?? ''] ?? TRY_AGAIN;
    if (err.name === 'CadreInviteUnreachableError') return UNREACHABLE;
    // Joined the cadre, but the books' strand refuses this device a seat: the error carries what somebody has to do.
    if (err.name === 'StrandSeatUnobtainableError') return `This browser joined, but can't write the books: ${err.message}`;
    if (err.name === 'StrandAwaitingFirstSyncError') {
      return err.phase === 'awaiting-member'
        ? 'This browser joined, but none of your devices holding the books is reachable. Is it online (bonum serve)?'
        : 'This browser joined, and the books are still arriving. Reload in a little while.';
    }
    const text = `${err.name ?? ''} ${err.code ?? ''} ${err.message ?? ''}`;
    if (/spent|expired|used/i.test(text)) return SPENT;
    if (/Unreachable|TimeoutError|timed? ?out|aborted/i.test(text)) return UNREACHABLE;
    if (/another party|different cadre|wrong party/i.test(text)) return REJECTION_TEXT['party-mismatch'];
    if (/prefix|decode|base64|shape|version/i.test(text)) return "That doesn't look like a device invitation. Copy the whole text, starting with sereus-invite:.";
    return err.message ?? String(e);
  }

  async function joinMyCadre() {
    if (!cadre || !invitationText.trim()) return;
    joinError = null;
    busy = 'Contacting your device…';
    joinAbort = new AbortController();
    const signal = AbortSignal.any([joinAbort.signal, AbortSignal.timeout(120_000)]);
    try {
      await cadre.joinCadre(invitationText, signal, (p) => {
        if (p.state === 'redeeming') busy = p.pass === 1 ? 'Contacting your device…' : `Contacting your device… (attempt ${p.pass})`;
        else if (p.state === 'waiting') {
          const why = p.reason === 'no-member-answered' ? "Your device isn't answering" : 'Your device is busy';
          busy = `${why}; trying again at ${new Date(p.retryAtMs).toLocaleTimeString()}. Is it online (bonum serve)?`;
        }
      });
      busy = 'Receiving your books…';
      await initializeAppData();
      notifySuccess('This browser joined your cadre.');
      goto('/');
    } catch (e) {
      joinError = joinAbort?.signal.aborted ? 'Stopped. Try again when your device is online.' : explainJoinError(e);
    } finally {
      busy = null;
      joinAbort = null;
    }
  }

  function stopJoining() {
    joinAbort?.abort();
  }

  async function inviteDevice() {
    if (!cadre) return;
    try {
      const result = await cadre.inviteDevice();
      invitation = { encoded: result.encoded, reach: typeof result.reach === 'string' ? result.reach : JSON.stringify(result.reach) };
      // A QR code for a phone's camera; an invitation too long for one is shown as text only.
      const QRCode = (await import('qrcode')).default;
      invitationQr = await QRCode.toDataURL(result.encoded, { errorCorrectionLevel: 'L', margin: 1, width: 280 }).catch(() => null);
    } catch (e) {
      notifyError(e, 'Could not create an invitation');
    }
  }

  async function setRelays(relays: string[]) {
    if (!cadre) return;
    busy = 'Reconnecting with the new relays…';
    try {
      await cadre.setRelays(relays);
      relayInput = '';
      await refreshLists();
    } catch (e) {
      notifyError(e, 'Could not change relays');
    } finally {
      busy = null;
    }
  }

  async function leaveThisDevice() {
    if (!cadre) return;
    const ok = confirm('Remove this browser\'s copy? This deletes the books, identity and keys kept in this browser. Your cadre and its other devices keep everything; this browser starts over, not set up.');
    if (!ok) return;
    busy = 'Removing this browser\'s copy…';
    try {
      await cadre.leaveThisDevice();
      location.assign('/sereus'); // a full reload: nothing of the old device stays in memory
    } catch (e) {
      busy = null;
      notifyError(e, 'Could not remove this browser\'s copy');
    }
  }

  async function exportOwnerKey() {
    if (!cadre) return;
    try {
      exported = (await cadre.exportOwnerKey(exportPassphrase || undefined)).exportText;
    } catch (e) {
      notifyError(e, 'Could not export the owner key');
    }
  }

  async function importOwnerKey() {
    if (!cadre || !importText.trim()) return;
    try {
      const result = await cadre.importOwnerKey(importText, importPassphrase);
      notifySuccess(result.wired ? 'Owner key imported: this browser is now an owner.' : 'Owner key stored; it takes effect once your cadre lists it as an owner.');
      importText = ''; importPassphrase = '';
      await refreshLists();
    } catch (e) {
      notifyError(e, 'Could not import the owner key');
    }
  }

  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => notifySuccess('Copied'));
</script>

<div class="sereus-page">
  <header class="page-header">
    <a href="/settings" class="back-link">← Settings</a>
    <h1>Sereus</h1>
  </header>

  {#if !USE_OPTIMYSTIC}
    <section class="card">
      <h2>This browser keeps its books locally</h2>
      <p class="note">Your books live in this browser only. To join your cadre (your other devices, such as the
        <code>bonum</code> command on a home server), run the app in Sereus mode: <code>yarn dev:p2p</code>.</p>
    </section>
  {:else}
    <section class="card" data-testid="this-device">
      <h2>This device</h2>
      <dl>
        <dt>Status</dt><dd data-testid="device-status">{statusText[device.status] ?? device.status}{device.error ? ` (${device.error})` : ''}</dd>
        <dt>Device id</dt><dd><code title={device.peerId}>{short(device.peerId)}</code></dd>
        {#if device.status !== 'not-set-up'}
          <dt>Role</dt><dd>{device.owner ? 'Owner (can invite devices)' : 'Member'}</dd>
          <dt>Books</dt><dd>{device.booksStrandId ? `${short(device.booksStrandId)} ` : 'arriving from your cadre…'}</dd>
        {/if}
      </dl>
    </section>

    {#if busy}
      <div class="busy" role="status">{busy}{#if joinAbort} <button class="btn-link" onclick={stopJoining}>Stop trying</button>{/if}</div>
    {/if}

    {#if device.status === 'not-set-up'}
      <section class="card choices">
        <div class="choice">
          <h2>Start new books here</h2>
          <p class="note">Creates a new cadre with this browser as its owner, and new books in it. This browser is then
            the only copy; adding an always-on device later keeps them safe.</p>
          <button class="btn btn-primary" onclick={startNewBooks} disabled={!!busy}>Start new books</button>
        </div>
        <div class="choice">
          <h2>Join my cadre</h2>
          <p class="note">Paste a device invitation from one of your devices that is online, e.g. from
            <code>bonum invite-device</code> on your always-on machine.</p>
          <textarea bind:value={invitationText} rows="4" placeholder="sereus-invite:1.…" data-testid="invitation"></textarea>
          {#if joinError}<p class="error" role="alert">{joinError}</p>{/if}
          <button class="btn btn-primary" onclick={joinMyCadre} disabled={!!busy || !invitationText.trim()}>Join</button>
        </div>
      </section>
    {:else}
      <section class="card">
        <h2>My devices <button class="btn-link" onclick={refreshLists}>Refresh</button></h2>
        <table>
          <thead><tr><th>Device</th><th>Kind</th><th>Last seen</th></tr></thead>
          <tbody>
            {#each machines as m (m.peerId)}
              <tr>
                <td><code title={m.peerId}>{short(m.peerId)}</code>{m.isSelf ? ' (this browser)' : ''}</td>
                <td>{m.alwaysOn ? 'Always-on' : 'Occasional'}</td>
                <td>{ago(m.lastPublishedAt)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
        {#if device.owner && !reachable}
          <p class="note invite-note">To add a device, invite it from your always-on device (<code>bonum invite-device</code>):
            a browser can't accept connections, and no other device of your cadre is reachable yet. Adding a relay below
            also makes this browser reachable.</p>
        {:else if device.owner}
          <div class="invite">
            <button class="btn btn-secondary" onclick={inviteDevice}>Invite a device</button>
            {#if invitation}
              <p class="note">One device, within 24 hours. This browser can't accept connections itself
                {invitation.reach === 'issuer-only' ? 'and no other device of your cadre is reachable, so this invitation will only work from a device that can reach this browser. Prefer inviting from your always-on device.' : '.'}</p>
              {#if invitationQr}<img class="qr" src={invitationQr} alt="Device invitation as a QR code" />{/if}
              <div class="invitation"><code>{invitation.encoded}</code><button class="btn-link" onclick={() => copy(invitation!.encoded)}>Copy</button></div>
            {/if}
          </div>
        {/if}
      </section>

      <section class="card">
        <h2>Owner keys</h2>
        <table>
          <thead><tr><th>Label</th><th>Key</th><th>Held here</th></tr></thead>
          <tbody>
            {#each ownerKeys as k (k.key)}
              <tr><td>{k.label ?? '—'}</td><td><code title={k.key}>{short(k.key)}</code></td><td>{k.heldHere ? 'Yes' : ''}</td></tr>
            {/each}
          </tbody>
        </table>
        {#if ownerKeys.some((k) => k.heldHere)}
          <div class="key-form">
            <h3>Export this browser's owner key</h3>
            <p class="note">For recovery, or to make another device an owner. Anyone holding this text can act as the owner
              of your cadre: lock it with a passphrase, and keep it somewhere safe.</p>
            <input type="password" bind:value={exportPassphrase} placeholder="Passphrase (recommended)" autocomplete="new-password" />
            <button class="btn btn-secondary" onclick={exportOwnerKey}>Export</button>
            {#if exported}
              <div class="invitation"><code>{exported}</code><button class="btn-link" onclick={() => copy(exported!)}>Copy</button></div>
            {/if}
          </div>
        {:else}
          <div class="key-form">
            <h3>Import an owner key</h3>
            <p class="note">Paste an owner key exported from another of your devices to make this browser an owner too.</p>
            <textarea bind:value={importText} rows="3" placeholder="Exported owner key text"></textarea>
            <input type="password" bind:value={importPassphrase} placeholder="Passphrase, if it was locked" autocomplete="off" />
            <button class="btn btn-secondary" onclick={importOwnerKey} disabled={!importText.trim()}>Import</button>
          </div>
        {/if}
      </section>

      <section class="card">
        <h2>Relays</h2>
        {#each device.relays as r (r)}
          <div class="relay"><code>{r}</code><button class="btn-link" onclick={() => setRelays(device.relays.filter((x) => x !== r))}>Remove</button></div>
        {:else}
          <p class="note">No relays: other devices can't reach this browser, but it can still reach your always-on device.</p>
        {/each}
        <div class="relay-add">
          <input bind:value={relayInput} placeholder="/dns4/relay.example/tcp/443/wss/p2p/…" />
          <button class="btn btn-secondary" onclick={() => setRelays([...device.relays, relayInput.trim()])} disabled={!relayInput.trim() || !!busy}>Add</button>
        </div>
      </section>
      <section class="card leave">
        <h2>Leave this device</h2>
        <p class="note">Deletes this browser's books, identity and keys. Your cadre and its other devices keep everything.</p>
        <button class="btn btn-danger" onclick={leaveThisDevice} disabled={!!busy}>Remove this browser's copy</button>
      </section>
    {/if}
  {/if}
</div>

<style>
  .sereus-page { max-width: 760px; margin: 0 auto; padding: var(--space-lg); }
  .page-header { margin-bottom: var(--space-xl); }
  .back-link { display: block; font-size: 0.875rem; color: var(--text-muted); text-decoration: none; margin-bottom: var(--space-sm); }
  .back-link:hover { color: var(--accent-color); }
  .page-header h1 { margin: 0; font-size: 1.75rem; }
  .card { background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: var(--space-lg); margin-bottom: var(--space-lg); }
  .card h2 { margin: 0 0 var(--space-md) 0; font-size: 1.125rem; display: flex; align-items: center; gap: var(--space-sm); }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: var(--space-xs) var(--space-lg); margin: 0; }
  dt { color: var(--text-muted); }
  dd { margin: 0; }
  .choices { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-lg); }
  .choice { display: flex; flex-direction: column; gap: var(--space-sm); }
  .choice button { align-self: flex-start; }
  textarea, input { width: 100%; font-family: var(--font-mono, monospace); font-size: 0.8125rem; padding: var(--space-sm); border: 1px solid var(--border-color); border-radius: var(--radius-sm); background: var(--bg-primary); color: var(--text-primary); }
  .note { color: var(--text-muted); font-size: 0.875rem; margin: 0; }
  .error { color: rgb(220, 38, 38); font-size: 0.875rem; margin: 0; }
  .busy { padding: var(--space-md); margin-bottom: var(--space-lg); border-radius: var(--radius-md); background: var(--bg-secondary); }
  table { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
  th, td { text-align: left; padding: var(--space-xs) var(--space-sm); border-bottom: 1px solid var(--border-color); }
  .invite { margin-top: var(--space-md); display: flex; flex-direction: column; gap: var(--space-sm); }
  .invite > button, .choice > button { align-self: flex-start; }
  .invite-note { margin-top: var(--space-md); }
  .invitation { display: flex; gap: var(--space-sm); align-items: flex-start; }
  .invitation code { word-break: break-all; font-size: 0.75rem; }
  .relay, .relay-add { display: flex; gap: var(--space-sm); align-items: center; margin-bottom: var(--space-sm); }
  .btn-link { background: none; border: none; color: var(--accent-color); cursor: pointer; font-size: 0.8125rem; padding: 0; }
  .qr { width: 220px; height: 220px; image-rendering: pixelated; border: 1px solid var(--border-color); }
  .key-form { display: flex; flex-direction: column; gap: var(--space-sm); margin-top: var(--space-md); }
  .key-form h3 { margin: 0; font-size: 1rem; }
  .key-form button { align-self: flex-start; }
  .leave { border-color: rgba(239, 68, 68, 0.4); }
  .btn-danger { background: rgb(220, 38, 38); color: white; }
  @media (max-width: 640px) { .choices { grid-template-columns: 1fr; } }
</style>
