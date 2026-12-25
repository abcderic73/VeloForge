// ============================================================================
// Application Modal Controllers
// (Edit Name, Zwift Click Button Mapping, Cloud Auth, Feedback & Changelog)
// ============================================================================

import { CONTROLLER_ACTIONS, DEFAULT_CONTROLLER_BUTTON_MAP, DESKTOP_CONFIG } from '../config.js';
import { friendlyAuthError } from '../integrations/firebaseSync.js';
import {
  getReleases,
  getLatestVersion,
  fetchReleases,
  getGitHubReleasesUrl,
  markChangelogSeen,
} from '../changelog.js';
import {
  FEEDBACK_CATEGORIES,
  getCategoryMeta,
  getGitHubIssuesUrl,
  collectDiagnostics,
  formatDiagnosticsPreview,
  submitFeedback,
} from '../integrations/feedback.js';

function escHtml(s = '') {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

export function openEditNameModal(app) {
  const current = app.settings.firstName || app.getRiderFirstName() || '';

  app.openModal({
    title: 'Personalize Greeting',
    bodyHtml: `
      <form id="name-modal-form" style="display:flex;flex-direction:column;gap:10px">
        <div class="field">
          <label for="modal-first-name">First Name</label>
          <input class="input" id="modal-first-name" type="text" maxlength="40" placeholder="e.g. Alex" value="${escHtml(current)}" autocomplete="given-name" />
          <span class="field-hint">Shown on your Home screen greeting. Leave blank to use Guest mode (or your signed-in account name).</span>
        </div>
      </form>
    `,
    footerButtons: [
      { label: 'Cancel', className: 'btn btn-ghost', onClick: () => app.closeModal() },
      {
        label: 'Save Name',
        className: 'btn btn-primary',
        onClick: async () => {
          const nextName = (document.getElementById('modal-first-name')?.value || '').trim();
          await app.updateSettings({ firstName: nextName });
          app.closeModal();
        },
      },
    ],
  });

  const input = document.getElementById('modal-first-name');
  if (input) {
    input.focus();
    input.select();
  }
  document.getElementById('name-modal-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const nextName = (document.getElementById('modal-first-name')?.value || '').trim();
    await app.updateSettings({ firstName: nextName });
    app.closeModal();
  });
}

export function openControllerMappingModal(app) {
  const map = app.getControllerButtonMap();

  const groups = [
    {
      title: 'Left Pod — Arrows & Left Shift Button',
      buttons: [
        { key: 'SHFT_UP_L', label: 'Left Shift Button (0x100)' },
        { key: 'UP',        label: 'Up Arrow (▲)' },
        { key: 'DOWN',      label: 'Down Arrow (▼)' },
        { key: 'LEFT',      label: 'Left Arrow (◀)' },
        { key: 'RIGHT',     label: 'Right Arrow (▶)' },
      ],
    },
    {
      title: 'Right Pod — Letters & Right Shift Button',
      buttons: [
        { key: 'SHFT_UP_R', label: 'Right Shift Button (0x1000)' },
        { key: 'A',         label: 'Button A' },
        { key: 'B',         label: 'Button B' },
        { key: 'Y',         label: 'Button Y' },
        { key: 'Z',         label: 'Button Z' },
      ],
    },
    {
      title: 'Zwift Click v1 & Extra Ride Controls',
      buttons: [
        { key: 'PLUS',      label: 'Click v1 Plus (+)' },
        { key: 'MINUS',     label: 'Click v1 Minus (−)' },
        { key: 'POWERUP_L', label: 'PowerUp Left' },
        { key: 'POWERUP_R', label: 'PowerUp Right' },
      ],
    },
  ];

  const renderRows = (currentMap) => groups.map((g) => `
    <div style="margin-bottom:12px">
      <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--text-2);margin-bottom:6px">${escHtml(g.title)}</div>
      <div style="display:flex;flex-direction:column;gap:6px">
        ${g.buttons.map((b) => `
          <div data-ctrl-row="${escHtml(b.key)}" style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 10px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border);transition:border-color 0.15s ease,background 0.15s ease">
            <div style="font-size:12.5px;font-weight:600;color:var(--text-0)">${escHtml(b.label)}</div>
            <select class="select" data-ctrl-btn="${escHtml(b.key)}" style="width:auto;min-width:210px;padding:5px 8px;font-size:12px">
              ${CONTROLLER_ACTIONS.map((a) => `
                <option value="${escHtml(a.id)}" ${currentMap[b.key] === a.id ? 'selected' : ''}>${escHtml(a.label)}</option>
              `).join('')}
            </select>
          </div>
        `).join('')}
      </div>
    </div>
  `).join('');

  app.openModal({
    title: '🎛️ Zwift Click Button Mapping',
    bodyHtml: `
      <div id="vf-ctrl-map-live" style="margin-bottom:12px;padding:9px 11px;border-radius:8px;background:rgba(56,189,248,0.1);border:1px solid rgba(56,189,248,0.3);font-size:12px;color:var(--text-1)">
        💡 Press any button on your paired Zwift Click to highlight it below. Changes save automatically.
      </div>
      <div style="max-height:55vh;overflow-y:auto;padding-right:4px">
        ${renderRows(map)}
      </div>
    `,
    footerButtons: [
      {
        label: 'Reset Defaults',
        className: 'btn btn-ghost',
        onClick: async () => {
          await app.updateControllerButtonMap({ ...DEFAULT_CONTROLLER_BUTTON_MAP });
          app.toast('Restored default Zwift Click button mapping.', 'info');
          openControllerMappingModal(app);
        },
      },
      {
        label: 'Done',
        className: 'btn btn-primary',
        onClick: () => app.closeModal(),
      },
    ],
  });

  document.querySelectorAll('[data-ctrl-btn]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const key = sel.dataset.ctrlBtn;
      const nextMap = { ...app.getControllerButtonMap(), [key]: sel.value };
      await app.updateControllerButtonMap(nextMap);
    });
  });
}

export function openAuthModal(app, initialMode = 'signin') {
  let mode = initialMode === 'signup' ? 'signup' : 'signin';

  const renderModal = () => {
    const isSignUp = mode === 'signup';
    app.openModal({
      title: isSignUp ? 'Create Free VeloForge Account' : 'Sign In to VeloForge',
      bodyHtml: `
        <div class="segmented" style="margin-bottom:14px;width:100%;display:grid;grid-template-columns:1fr 1fr">
          <button type="button" id="auth-tab-signin" class="${!isSignUp ? 'active' : ''}">Sign In</button>
          <button type="button" id="auth-tab-signup" class="${isSignUp ? 'active' : ''}">Create Account</button>
        </div>

        <button type="button" class="btn btn-google" id="auth-btn-google" style="width:100%;justify-content:center;margin-bottom:12px">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <path fill="#4285F4" d="M23.5 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.45c-.28 1.49-1.12 2.75-2.38 3.6v2.99h3.85c2.25-2.07 3.58-5.12 3.58-8.78z"/>
            <path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.85-2.99c-1.07.72-2.44 1.15-4.08 1.15-3.14 0-5.8-2.12-6.75-4.97H1.27v3.08C3.24 21.29 7.3 24 12 24z"/>
            <path fill="#FBBC05" d="M5.25 14.28A7.22 7.22 0 0 1 4.87 12c0-.79.14-1.56.38-2.28V6.64H1.27A11.98 11.98 0 0 0 0 12c0 1.94.46 3.77 1.27 5.36l3.98-3.08z"/>
            <path fill="#EA4335" d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0 7.3 0 3.24 2.71 1.27 6.64l3.98 3.08C6.2 6.87 8.86 4.75 12 4.75z"/>
          </svg>
          Continue with Google
        </button>

        <div style="display:flex;align-items:center;gap:10px;margin:10px 0;color:var(--text-2);font-size:11px;text-transform:uppercase">
          <span style="flex:1;height:1px;background:var(--border)"></span>
          <span>or with email</span>
          <span style="flex:1;height:1px;background:var(--border)"></span>
        </div>

        <form id="auth-form" style="display:flex;flex-direction:column;gap:10px">
          ${isSignUp ? `
            <div class="field">
              <label for="auth-name">Name (optional)</label>
              <input class="input" id="auth-name" type="text" placeholder="e.g. Alex" autocomplete="name" />
            </div>
          ` : ''}
          <div class="field">
            <label for="auth-email">Email</label>
            <input class="input" id="auth-email" type="email" required placeholder="you@example.com" autocomplete="email" />
          </div>
          <div class="field">
            <label for="auth-pass">Password</label>
            <input class="input" id="auth-pass" type="password" required minlength="6" placeholder="At least 6 characters" autocomplete="${isSignUp ? 'new-password' : 'current-password'}" />
          </div>
          <div id="auth-error" class="hidden" style="font-size:12px;color:#fca5a5;background:rgba(239,68,68,0.14);border:1px solid rgba(239,68,68,0.35);padding:8px 10px;border-radius:8px"></div>
          <button type="submit" class="btn btn-primary" id="auth-submit" style="width:100%;justify-content:center;margin-top:4px">
            ${isSignUp ? 'Create Account & Sync' : 'Sign In & Sync'}
          </button>
        </form>

        ${!isSignUp ? `
          <div style="text-align:right;margin-top:8px">
            <button type="button" class="btn btn-ghost btn-sm" id="auth-btn-reset" style="border:none;padding:2px 4px;font-size:12px;color:var(--accent)">Forgot password?</button>
          </div>
        ` : ''}

        <p style="font-size:11px;color:var(--text-2);margin:12px 0 0;line-height:1.45">
          Syncs your athlete settings, custom workouts, uploaded GPX routes, and ride history across devices. Existing local data on this device will automatically merge into your account.
        </p>
      `,
      footerButtons: [
        { label: 'Continue as Guest', className: 'btn btn-ghost', onClick: () => app.closeModal() },
      ],
      onClose: () => {
        window.veloforgeDesktop?.cancelGoogleSignIn?.();
      },
    });

    const showErr = (msg) => {
      const el = document.getElementById('auth-error');
      if (!el) return;
      el.textContent = msg;
      el.classList.remove('hidden');
    };

    document.getElementById('auth-tab-signin')?.addEventListener('click', () => { mode = 'signin'; renderModal(); });
    document.getElementById('auth-tab-signup')?.addEventListener('click', () => { mode = 'signup'; renderModal(); });

    document.getElementById('auth-btn-google')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const origHtml = btn.innerHTML;
      btn.disabled = true;
      if (window.veloforgeDesktop?.isDesktop) {
        btn.textContent = 'Continue in your browser…';
      } else if (window.veloforgeMobile?.isNative) {
        btn.textContent = window.veloforgeMobile.usesNativeGoogleAuth
          ? 'Signing in with Google…'
          : 'Continue in your browser…';
      }
      try {
        const res = await app.cloud.signInWithGoogle();
        if (res) {
          app._onModalClose = null;
          app.closeModal();
          app.toast(`Signed in as ${app.cloud.displayName}! Syncing your data…`, 'success');
        }
      } catch (err) {
        btn.disabled = false;
        btn.innerHTML = origHtml;
        showErr(friendlyAuthError(err));
      }
    });

    document.getElementById('auth-btn-reset')?.addEventListener('click', async () => {
      const email = document.getElementById('auth-email')?.value?.trim();
      if (!email) {
        showErr('Enter your email address above first, then click Forgot password.');
        return;
      }
      try {
        await app.cloud.sendPasswordReset(email);
        app.toast(`Password reset link sent to ${email}!`, 'success');
      } catch (err) {
        showErr(friendlyAuthError(err));
      }
    });

    document.getElementById('auth-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const email = document.getElementById('auth-email')?.value?.trim() || '';
      const pass = document.getElementById('auth-pass')?.value || '';
      const name = document.getElementById('auth-name')?.value?.trim() || '';
      const submitBtn = document.getElementById('auth-submit');
      submitBtn.disabled = true;
      submitBtn.textContent = isSignUp ? 'Creating account…' : 'Signing in…';
      try {
        if (isSignUp) {
          await app.cloud.signUpWithEmail(email, pass, name);
          app.closeModal();
          app.toast('Account created! Syncing your data to the cloud…', 'success');
        } else {
          await app.cloud.signInWithEmail(email, pass);
          app.closeModal();
          app.toast(`Welcome back, ${app.cloud.displayName}!`, 'success');
        }
      } catch (err) {
        submitBtn.disabled = false;
        submitBtn.textContent = isSignUp ? 'Create Account & Sync' : 'Sign In & Sync';
        showErr(friendlyAuthError(err));
      }
    });
  };

  renderModal();
}

export function openFeedbackModal(app, initialCategory = 'bug') {
  let category = getCategoryMeta(initialCategory).id;
  let draftTitle = '';
  let draftDesc = '';
  let draftEmail = app.cloud.isSignedIn ? (app.cloud.user?.email || '') : '';
  let draftName = app.cloud.isSignedIn ? (app.cloud.user?.displayName || '') : '';
  let includeDiag = getCategoryMeta(category).defaultDiagnostics;
  let showDiagPreview = false;

  const renderSuccess = () => {
    app.openModal({
      title: 'Feedback Sent — Thank You!',
      bodyHtml: `
        <div style="display:flex;flex-direction:column;gap:12px">
          <div style="display:flex;align-items:center;gap:10px;padding:12px;border-radius:10px;background:rgba(34,197,94,0.12);border:1px solid rgba(34,197,94,0.35)">
            <span style="font-size:22px">✅</span>
            <div>
              <div style="font-weight:700;color:var(--text-0)">Report received!</div>
              <div style="font-size:12px;color:var(--text-1);margin-top:2px">
                Your feedback has been saved and will automatically appear in our GitHub issue tracker shortly.
              </div>
            </div>
          </div>

          <a class="btn btn-ghost" href="${getGitHubIssuesUrl()}" target="_blank" rel="noopener" style="justify-content:center;text-decoration:none">
            View VeloForge Issues on GitHub ↗
          </a>
        </div>
      `,
      footerButtons: [
        { label: 'Send Another', className: 'btn btn-ghost', onClick: () => openFeedbackModal(app, category) },
        { label: 'Done', className: 'btn btn-primary', onClick: () => app.closeModal() },
      ],
    });
  };

  const renderForm = () => {
    const meta = getCategoryMeta(category);
    const diag = collectDiagnostics(app, {
      includeBleLogs: category === 'bug' || category === 'sensor',
    });

    app.openModal({
      title: 'Send Feedback to VeloForge',
      bodyHtml: `
        <form id="fb-form" style="display:flex;flex-direction:column;gap:11px">
          <div>
            <div style="font-size:12px;font-weight:600;color:var(--text-1);margin-bottom:6px">What kind of feedback is this?</div>
            <div class="feedback-cat-grid">
              ${FEEDBACK_CATEGORIES.map((c) => `
                <button type="button" class="feedback-cat-btn ${c.id === category ? 'active' : ''}" data-fb-cat="${c.id}">
                  <span>${c.icon}</span>
                  <span>${c.label}</span>
                </button>
              `).join('')}
            </div>
          </div>

          <div class="field">
            <label for="fb-title">Summary</label>
            <input class="input" id="fb-title" type="text" required minlength="3" maxlength="160"
              placeholder="${escHtml(meta.titlePlaceholder)}" value="${escHtml(draftTitle)}" />
          </div>

          <div class="field">
            <label for="fb-desc">Details</label>
            <textarea class="textarea" id="fb-desc" rows="4" required minlength="5" maxlength="4000"
              placeholder="${escHtml(meta.descPlaceholder)}">${escHtml(draftDesc)}</textarea>
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
            <div class="field">
              <label for="fb-name">Your Name <span style="font-weight:400;color:var(--text-2)">(optional)</span></label>
              <input class="input" id="fb-name" type="text" maxlength="80" placeholder="Anonymous Rider" value="${escHtml(draftName)}" />
            </div>
            <div class="field">
              <label for="fb-email">Reply Email <span style="font-weight:400;color:var(--text-2)">(optional, private)</span></label>
              <input class="input" id="fb-email" type="email" maxlength="160" placeholder="you@example.com" value="${escHtml(draftEmail)}" />
            </div>
          </div>
          <div class="field-hint" style="margin-top:-6px">
            No GitHub account needed. Reports post to our <a href="${getGitHubIssuesUrl()}" target="_blank" rel="noopener" style="color:var(--accent)">GitHub Issues</a>; your email stays private in Firebase and is never posted publicly.
          </div>

          <!-- Anti-spam honeypot (hidden from humans) -->
          <input type="text" id="fb-website" tabindex="-1" autocomplete="off" aria-hidden="true"
            style="position:absolute;left:-9999px;width:1px;height:1px;opacity:0" />

          <div style="padding:9px 11px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border)">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
              <label style="display:flex;align-items:center;gap:8px;font-size:12px;font-weight:600;cursor:pointer;color:var(--text-1)">
                <input type="checkbox" id="fb-diag" ${includeDiag ? 'checked' : ''} style="accent-color:var(--accent);cursor:pointer" />
                Include browser &amp; sensor diagnostics${category === 'bug' || category === 'sensor' ? ' (+ recent BLE log)' : ''}
              </label>
              <button type="button" class="btn btn-ghost btn-sm" id="fb-toggle-preview" style="border:none;padding:2px 6px;font-size:11px;color:var(--accent)">
                ${showDiagPreview ? 'Hide preview' : 'Preview'}
              </button>
            </div>
            <pre id="fb-diag-preview" class="feedback-diag-preview ${showDiagPreview ? '' : 'hidden'}">${escHtml(formatDiagnosticsPreview(diag))}</pre>
          </div>

          <div id="fb-error" class="hidden" style="font-size:12px;color:#fca5a5;background:rgba(239,68,68,0.14);border:1px solid rgba(239,68,68,0.35);padding:9px 11px;border-radius:8px;line-height:1.45"></div>

          <button type="submit" class="btn btn-primary" id="fb-submit" style="width:100%;justify-content:center;margin-top:2px">
            🚀 Submit ${meta.label}
          </button>
        </form>
      `,
      footerButtons: [
        { label: 'Cancel', className: 'btn btn-ghost', onClick: () => app.closeModal() },
      ],
    });

    const captureDraft = () => {
      draftTitle = document.getElementById('fb-title')?.value || '';
      draftDesc = document.getElementById('fb-desc')?.value || '';
      draftName = document.getElementById('fb-name')?.value || '';
      draftEmail = document.getElementById('fb-email')?.value || '';
      includeDiag = Boolean(document.getElementById('fb-diag')?.checked);
    };

    document.querySelectorAll('[data-fb-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        captureDraft();
        category = btn.dataset.fbCat;
        includeDiag = getCategoryMeta(category).defaultDiagnostics;
        renderForm();
      });
    });

    document.getElementById('fb-diag')?.addEventListener('change', (e) => {
      includeDiag = e.target.checked;
    });

    document.getElementById('fb-toggle-preview')?.addEventListener('click', () => {
      showDiagPreview = !showDiagPreview;
      const pre = document.getElementById('fb-diag-preview');
      const toggleBtn = document.getElementById('fb-toggle-preview');
      if (pre) pre.classList.toggle('hidden', !showDiagPreview);
      if (toggleBtn) toggleBtn.textContent = showDiagPreview ? 'Hide preview' : 'Preview';
    });

    document.getElementById('fb-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      captureDraft();
      const submitBtn = document.getElementById('fb-submit');
      const errEl = document.getElementById('fb-error');
      if (errEl) errEl.classList.add('hidden');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Submitting…';

      try {
        const freshDiag = collectDiagnostics(app, {
          includeBleLogs: category === 'bug' || category === 'sensor',
        });
        await submitFeedback({
          category,
          title: draftTitle,
          description: draftDesc,
          contactEmail: draftEmail,
          reporterName: draftName,
          includeDiagnostics: includeDiag,
          diagnostics: freshDiag,
          honeypot: document.getElementById('fb-website')?.value || '',
          cloud: app.cloud,
        });
        app.toast('Feedback received — thank you!', 'success');
        renderSuccess();
      } catch (err) {
        submitBtn.disabled = false;
        submitBtn.textContent = `🚀 Submit ${getCategoryMeta(category).label}`;
        if (errEl) {
          errEl.innerHTML = `
            <div>${escHtml(err?.message || 'Could not submit feedback right now.')}</div>
            ${err?.fallbackGithubUrl ? `
              <div style="margin-top:6px">
                <a href="${escHtml(err.fallbackGithubUrl)}" target="_blank" rel="noopener" style="color:#7dd3fc;font-weight:600">
                  Open pre-filled issue on GitHub instead ↗
                </a>
              </div>
            ` : ''}
          `;
          errEl.classList.remove('hidden');
        }
      }
    });
  };

  renderForm();
}

export function openChangelogModal(app) {
  let releases = getReleases();

  const tagLabel = (type) => {
    if (type === 'new') return 'New';
    if (type === 'fix') return 'Fix';
    return 'Improved';
  };

  const renderModal = (refreshing = false) => {
    const latestVer = releases[0]?.version || getLatestVersion();
    const releasesHtml = releases.map((rel, idx) => `
      <div class="changelog-release">
        <div class="changelog-release-head">
          <div style="display:flex;align-items:center;gap:6px">
            <span class="changelog-ver-pill">v${escHtml(rel.version)}</span>
            ${idx === 0 ? '<span class="changelog-latest-tag">Latest</span>' : ''}
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            <span class="changelog-date">${escHtml(rel.date)}</span>
            ${rel.url ? `<a href="${escHtml(rel.url)}" target="_blank" rel="noopener" style="font-size:11px;color:var(--text-2);text-decoration:none" title="View release on GitHub">↗</a>` : ''}
          </div>
        </div>
        <h4 class="changelog-release-title">${escHtml(rel.title)}</h4>
        <ul class="changelog-items">
          ${(rel.items || []).map((item) => `
            <li>
              <span class="changelog-tag ${escHtml(item.type || 'improved')}">${tagLabel(item.type)}</span>
              <span>${escHtml(item.text)}</span>
            </li>
          `).join('')}
        </ul>
      </div>
    `).join('');

    app.openModal({
      title: `What’s New in VeloForge (v${latestVer})`,
      bodyHtml: `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px;font-size:11px;color:var(--text-2)">
          <span>${refreshing ? 'Checking for new releases…' : 'Major updates & rider-facing release highlights'}</span>
          <button type="button" class="btn btn-ghost btn-sm" id="cl-btn-refresh" ${refreshing ? 'disabled' : ''} style="border:none;padding:2px 6px;font-size:11px;color:var(--accent)">↻ Refresh</button>
        </div>
        <div class="changelog-list">${releasesHtml}</div>
      `,
      footerButtons: [
        {
          label: 'All Releases ↗',
          className: 'btn btn-ghost',
          onClick: () => window.open(getGitHubReleasesUrl(), '_blank', 'noopener'),
        },
        {
          label: '💬 Send Feedback',
          className: 'btn btn-ghost',
          onClick: () => openFeedbackModal(app, 'feature'),
        },
        {
          label: 'Done',
          className: 'btn btn-primary',
          onClick: () => app.closeModal(),
        },
      ],
    });

    document.getElementById('cl-btn-refresh')?.addEventListener('click', () => refresh(true));
  };

  const refresh = async (force = false) => {
    if (force) renderModal(true);
    const res = await fetchReleases({ force });
    releases = res.releases || getReleases();
    markChangelogSeen(releases[0]?.version);
    app._updateVersionChrome();
    if (!document.getElementById('modal-backdrop')?.classList.contains('hidden')) {
      renderModal(false);
    }
  };

  markChangelogSeen(releases[0]?.version);
  app._updateVersionChrome();
  renderModal(false);
  refresh(false);
}

export function openEditRideModal(app, rideId) {
  const ride = (app.rides || []).find((r) => r.id === rideId);
  if (!ride) return;

  const currentRpe = Number(ride.rpe || 0);
  const rpeLabels = {
    1: '1 — Very Easy',
    2: '2 — Easy',
    3: '3 — Moderate',
    4: '4 — Somewhat Hard',
    5: '5 — Hard',
    6: '6 — Hard+',
    7: '7 — Very Hard',
    8: '8 — Very Hard+',
    9: '9 — Near Max',
    10: '10 — All-Out Max',
  };

  app.openModal({
    title: '✎ Edit Ride Details',
    bodyHtml: `
      <form id="edit-ride-form" style="display:flex;flex-direction:column;gap:12px">
        <div class="field">
          <label for="er-title">Ride Title</label>
          <input class="input" id="er-title" type="text" required maxlength="120" value="${escHtml(ride.title || 'Indoor Ride')}" />
        </div>
        <div class="field">
          <label for="er-rpe">Perceived Effort — RPE (1–10)</label>
          <select class="select" id="er-rpe">
            <option value="0" ${!currentRpe ? 'selected' : ''}>Not set</option>
            ${Object.entries(rpeLabels).map(([val, lbl]) => `
              <option value="${val}" ${Number(val) === currentRpe ? 'selected' : ''}>${lbl}</option>
            `).join('')}
          </select>
        </div>
        <div class="field">
          <label for="er-notes">Post-Ride Notes</label>
          <textarea class="textarea" id="er-notes" rows="4" maxlength="1000" placeholder="How did your legs feel? Cadence, nutrition, trainer notes…">${escHtml(ride.notes || '')}</textarea>
        </div>
      </form>
    `,
    footerButtons: [
      { label: 'Cancel', className: 'btn btn-ghost', onClick: () => app.closeModal() },
      {
        label: '💾 Save Changes',
        className: 'btn btn-primary',
        onClick: async () => {
          const title = document.getElementById('er-title')?.value?.trim() || ride.title || 'Indoor Ride';
          const rpeVal = Number(document.getElementById('er-rpe')?.value || 0);
          const notes = (document.getElementById('er-notes')?.value || '').trim();
          await app.updateRideMetadata(ride.id, {
            title,
            rpe: rpeVal >= 1 && rpeVal <= 10 ? rpeVal : null,
            notes,
          });
          app.closeModal();
        },
      },
    ],
  });

  document.getElementById('edit-ride-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const title = document.getElementById('er-title')?.value?.trim() || ride.title || 'Indoor Ride';
    const rpeVal = Number(document.getElementById('er-rpe')?.value || 0);
    const notes = (document.getElementById('er-notes')?.value || '').trim();
    await app.updateRideMetadata(ride.id, {
      title,
      rpe: rpeVal >= 1 && rpeVal <= 10 ? rpeVal : null,
      notes,
    });
    app.closeModal();
  });
}

export function openWindowsDownloadModal(app) {
  const url = DESKTOP_CONFIG.windowsInstallerUrl;
  const releasesUrl = DESKTOP_CONFIG.releasesUrl;
  const ver = DESKTOP_CONFIG.latestVersion || '1.0.3';

  const startDownload = () => {
    app.closeModal();
    if (window.veloforgeDesktop?.openExternal) {
      window.veloforgeDesktop.openExternal(url);
    } else {
      const a = document.createElement('a');
      a.href = url;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    app.toast(`Downloading VeloForge-Setup.exe (v${ver})…`, 'info');
  };

  app.openModal({
    title: `🖥️ Download VeloForge Desktop (v${ver})`,
    bodyHtml: `
      <div style="display:flex;flex-direction:column;gap:12px;font-size:13px;color:var(--text-1);line-height:1.5">
        <div style="padding:10px 12px;border-radius:8px;background:rgba(245,158,11,0.1);border:1px solid rgba(245,158,11,0.35);color:var(--text-0)">
          <div style="font-weight:700;margin-bottom:4px">🛡️ Heads up: You may see a Windows SmartScreen notice</div>
          <div style="font-size:12px;color:var(--text-1);line-height:1.45">
            VeloForge Desktop is open-source and digitally signed with <strong>Microsoft Azure Artifact Signing</strong> (Publisher: <strong>Eric Wohnig</strong>). Because newly released builds take time to build SmartScreen download reputation, Edge or Windows may show a caution warning.
          </div>
        </div>

        <div style="padding:10px 12px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border);font-size:12.5px">
          <div style="font-weight:700;color:var(--text-0);margin-bottom:6px">If Windows SmartScreen appears:</div>
          <ol style="margin:0;padding-left:18px;display:flex;flex-direction:column;gap:5px">
            <li><strong>In Edge / Chrome downloads</strong> (if warned): click <strong>···</strong> → <strong>Keep</strong> → <strong>Show more</strong> → <strong>Keep anyway</strong>.</li>
            <li><strong>On the blue "Windows protected your PC" box</strong>: click <strong>More info</strong>, verify Publisher says <strong>Eric Wohnig</strong>, then click <strong>Run anyway</strong>.</li>
          </ol>
        </div>

        <div style="font-size:11.5px;color:var(--text-2)">
          Prefer zero download? You can always run VeloForge directly in Chrome, Edge, or Brave—or install it as a Browser App from the Install menu.
        </div>
      </div>
    `,
    footerButtons: [
      {
        label: 'View on GitHub ↗',
        className: 'btn btn-ghost',
        onClick: () => window.open(releasesUrl, '_blank', 'noopener'),
      },
      {
        label: 'Cancel',
        className: 'btn btn-ghost',
        onClick: () => app.closeModal(),
      },
      {
        label: '⬇ Download Installer (.exe)',
        className: 'btn btn-primary',
        onClick: startDownload,
      },
    ],
  });
}

export function openDeleteAccountModal(app) {
  if (!app.cloud?.isSignedIn) {
    app.toast('You are not signed in to a VeloForge cloud account.', 'info');
    return;
  }

  const email = app.cloud.user?.email || app.cloud.displayName || 'your account';
  const providers = app.cloud.getAuthProviders();
  const hasPasswordProvider = providers.includes('password');
  const hasGoogleProvider = providers.includes('google.com');
  let requireReauth = app.cloud.needsRecentReauth();
  let busy = false;

  const renderModal = (errMsg = '') => {
    const needsPwInput = requireReauth && hasPasswordProvider;
    const needsGoogleBtn = requireReauth && hasGoogleProvider && !hasPasswordProvider;

    app.openModal({
      title: '⚠️ Delete VeloForge Account',
      bodyHtml: `
        <div style="display:flex;flex-direction:column;gap:12px;font-size:13px;color:var(--text-1);line-height:1.5">
          <div style="padding:10px 12px;border-radius:8px;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.35);color:var(--text-0)">
            <div style="font-weight:700;margin-bottom:4px">This action is permanent and cannot be undone.</div>
            <div style="font-size:12px;color:var(--text-1)">
              Deleting <strong>${escHtml(email)}</strong> will permanently erase your VeloForge Firebase login and all cloud-synced athlete settings, custom workouts, uploaded GPX routes, and ride history.
            </div>
          </div>

          <label style="display:flex;align-items:flex-start;gap:8px;font-size:12.5px;cursor:pointer;color:var(--text-0)">
            <input type="checkbox" id="del-acct-clear-local" style="margin-top:2px" />
            <span>Also delete local data stored on this device (settings, custom workouts, routes &amp; ride history)</span>
          </label>

          <label style="display:flex;align-items:flex-start;gap:8px;font-size:12.5px;cursor:pointer;color:var(--text-0)">
            <input type="checkbox" id="del-acct-confirm" style="margin-top:2px" />
            <span>I understand my VeloForge account and cloud-synced data will be permanently deleted.</span>
          </label>

          ${needsPwInput ? `
            <div class="field" style="margin-top:2px">
              <label for="del-acct-password">Confirm Password to Verify Identity</label>
              <input class="input" type="password" id="del-acct-password" autocomplete="current-password" placeholder="Enter your account password" />
            </div>
          ` : ''}

          ${needsGoogleBtn ? `
            <div style="font-size:12px;color:var(--text-2);padding:8px 10px;border-radius:8px;background:var(--bg-0);border:1px solid var(--border)">
              For security, clicking <strong>Permanently Delete Account</strong> will briefly prompt you to verify with Google before completing deletion.
            </div>
          ` : ''}

          <div id="del-acct-error" class="${errMsg ? '' : 'hidden'}" style="padding:8px 10px;border-radius:8px;background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.4);color:#fca5a5;font-size:12px">
            ${escHtml(errMsg)}
          </div>
        </div>
      `,
      footerButtons: [
        {
          label: 'Cancel',
          className: 'btn btn-ghost',
          onClick: () => { if (!busy) app.closeModal(); },
        },
        {
          label: 'Permanently Delete Account',
          className: 'btn btn-danger',
          onClick: async () => {
            if (busy) return;
            const confirmed = document.getElementById('del-acct-confirm')?.checked;
            const clearLocal = Boolean(document.getElementById('del-acct-clear-local')?.checked);
            const showErr = (msg) => {
              const el = document.getElementById('del-acct-error');
              if (!el) return;
              el.textContent = msg;
              el.classList.remove('hidden');
            };

            if (!confirmed) {
              showErr('Please check the confirmation box first.');
              return;
            }

            const pwVal = document.getElementById('del-acct-password')?.value || '';
            if (needsPwInput && !pwVal) {
              showErr('Please enter your password to verify your identity.');
              return;
            }

            busy = true;
            const delBtn = document.querySelector('#modal-footer .btn-danger');
            if (delBtn) {
              delBtn.disabled = true;
              delBtn.textContent = 'Deleting account…';
            }

            try {
              if (requireReauth) {
                if (hasPasswordProvider && pwVal) {
                  await app.cloud.reauthenticateWithPassword(pwVal);
                } else if (hasGoogleProvider) {
                  await app.cloud.reauthenticateWithGoogle();
                }
              }
              await app.deleteCloudAccount({ clearLocal });
              app.closeModal();
            } catch (err) {
              busy = false;
              if (err?.code === 'auth/requires-recent-login') {
                requireReauth = true;
                renderModal(friendlyAuthError(err));
                return;
              }
              if (delBtn) {
                delBtn.disabled = false;
                delBtn.textContent = 'Permanently Delete Account';
              }
              showErr(friendlyAuthError(err));
            }
          },
        },
      ],
    });
  };

  renderModal();
}
