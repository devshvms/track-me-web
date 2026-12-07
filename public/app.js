import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getAuth, signInWithPopup, GoogleAuthProvider, signOut, onAuthStateChanged, deleteUser } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { getFirestore, collection, getDocs, deleteDoc, addDoc, query, where, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";

// Firebase config is provided by /firebase-config.js (loaded via a script tag
// before this module). See public/firebase-config.example.js.
const firebaseConfig = window.__FIREBASE_CONFIG__;
if (!firebaseConfig) {
  throw new Error("Missing Firebase config: include firebase-config.js before app.js");
}

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const provider = new GoogleAuthProvider();

// UI Elements
const authButton = document.getElementById("auth-button");
const accountSection = document.getElementById("account");
const accountLink = document.getElementById("account-link");
const userNameSpan = document.getElementById("user-name");
const userEmailSpan = document.getElementById("user-email");
const confirmInput = document.getElementById("confirm-delete");
const deleteBtn = document.getElementById("delete-account-btn");
const feedbackInput = document.getElementById("feedback");
const messageEl = document.getElementById("delete-message");
const accountSignedOut = document.getElementById("account-signed-out");
const accountSignedIn = document.getElementById("account-signed-in");
const accountSignInButton = document.getElementById("account-sign-in");
const isV2Landing = document.body.dataset.landingVariant === "v2";

// Personalize store CTA hierarchy by visitor device platform
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isAndroid = /Android/i.test(navigator.userAgent);
if (isIOS) document.body.classList.add("is-ios");
else if (isAndroid) document.body.classList.add("is-android");

let currentUser = null;

onAuthStateChanged(auth, (user) => {
    if (user) {
        currentUser = user;
        authButton.textContent = "Sign Out";
        if (isV2Landing) {
            accountSection.dataset.authState = "signed-in";
            accountSignedOut.hidden = true;
            accountSignedIn.hidden = false;
        } else {
            accountSection.classList.remove("hidden");
            accountLink.style.display = "inline-block";
        }
        userNameSpan.textContent = user.displayName || "Explorer";
        userEmailSpan.textContent = user.email;
        checkExportStatus(user.uid);
    } else {
        currentUser = null;
        authButton.textContent = "Sign In";
        if (isV2Landing) {
            accountSection.dataset.authState = "signed-out";
            accountSignedOut.hidden = false;
            accountSignedIn.hidden = true;
        } else {
            accountSection.classList.add("hidden");
            accountLink.style.display = "none";
        }
        confirmInput.value = "";
        deleteBtn.disabled = true;
        messageEl.textContent = "";
        messageEl.style.color = "";
    }
});

function handleAuthAction() {
    if (currentUser) {
        signOut(auth);
    } else {
        signInWithPopup(auth, provider).catch(error => {
            console.error("Auth error:", error);
            alert("Sign in failed: " + error.message);
        });
    }
}

authButton.addEventListener("click", handleAuthAction);
if (accountSignInButton) accountSignInButton.addEventListener("click", handleAuthAction);
window.__TRACKME_AUTH_READY__ = true;

confirmInput.addEventListener("input", (e) => {
    if (e.target.value === "DELETE") {
        deleteBtn.disabled = false;
    } else {
        deleteBtn.disabled = true;
    }
});

deleteBtn.addEventListener("click", async () => {
    if (!currentUser || confirmInput.value !== "DELETE") return;

    const confirmWipe = confirm("Are you absolutely sure? This will delete all your GPS rides and your account. This cannot be undone.");
    if (!confirmWipe) return;

    deleteBtn.disabled = true;
    messageEl.textContent = "Deleting data... please wait.";
    messageEl.style.color = "#1976d2";

    try {
        const uid = currentUser.uid;

        // 1. Submit feedback
        const feedback = feedbackInput.value.trim();
        if (feedback) {
            await addDoc(collection(db, "feedbacks"), {
                text: feedback,
                type: "account_deletion_web",
                timestamp: serverTimestamp(),
                uid: uid
            });
        }

        // 2. Delete all rides and their points
        const ridesRef = collection(db, "users", uid, "rides");
        const ridesSnapshot = await getDocs(ridesRef);

        for (const rideDoc of ridesSnapshot.docs) {
            const pointsRef = collection(rideDoc.ref, "points");
            const pointsSnapshot = await getDocs(pointsRef);
            for (const pointDoc of pointsSnapshot.docs) {
                await deleteDoc(pointDoc.ref);
            }
            await deleteDoc(rideDoc.ref);
        }

        // 3. Delete emergency configuration, emergency delivery logs, and authored feedback.
        for (const collectionName of ["emergency_config", "emergency_logs"]) {
            const records = await getDocs(collection(db, "users", uid, collectionName));
            for (const record of records.docs) {
                await deleteDoc(record.ref);
            }
        }

        const feedbackRecords = await getDocs(
            query(collection(db, "feedbacks"), where("uid", "==", uid))
        );
        for (const feedbackRecord of feedbackRecords.docs) {
            await deleteDoc(feedbackRecord.ref);
        }

        // 4. Delete auth user
        await deleteUser(currentUser);
        
        messageEl.textContent = "Account successfully deleted.";
        messageEl.style.color = "green";
    } catch (error) {
        console.error("Delete failed:", error);
        if (error.code === 'auth/requires-recent-login') {
            messageEl.textContent = "Error: Please sign out and sign back in to verify your identity before deleting your account.";
        } else {
            messageEl.textContent = "Error: " + error.message;
        }
        messageEl.style.color = "red";
        deleteBtn.disabled = false;
    }
});

// --- Data Portability & Archive Export Logic ---
function displayExportStatus(data) {
    const container = document.getElementById('export-status-container');
    const iconEl = document.getElementById('export-status-icon');
    const titleEl = document.getElementById('export-status-title');
    const messageEl = document.getElementById('export-status-message');
    const downloadAction = document.getElementById('export-download-action');
    const downloadLink = document.getElementById('export-download-link');
    const requestBtn = document.getElementById('export-request-btn');

    if (!container) return;
    container.style.display = 'block';
    container.hidden = false;

    if (data.status === 'COMPLETED') {
        if (requestBtn) requestBtn.style.display = 'none'; // Hide duplicate blue button
        if (requestBtn) requestBtn.hidden = true;
        iconEl.textContent = '✅';
        titleEl.textContent = 'Archive Ready for Download';
        messageEl.textContent = 'Your archive is ready. The ZIP is assembled from your own data when you download it and expires after the retention window.';
        downloadAction.style.display = 'block';
        downloadAction.hidden = false;
        downloadLink.href = data.downloadUrl || '#';
    } else {
        if (requestBtn) requestBtn.textContent = 'Data Requested...';
        if (requestBtn) requestBtn.disabled = true;
        if (requestBtn) requestBtn.hidden = false;
        iconEl.textContent = '⏳';
        titleEl.textContent = 'Export request is processing';
        messageEl.textContent = 'The export metadata is being prepared. Refresh this section shortly to get the tokenized download link.';
        downloadAction.style.display = 'none';
        downloadAction.hidden = true;
    }
}

async function checkExportStatus(userId) {
    try {
        const idToken = await currentUser.getIdToken(true);
        const res = await fetch(`/api/export/status?userId=${encodeURIComponent(userId)}`, {
            headers: { 'Authorization': `Bearer ${idToken}` }
        });
        if (res.ok) {
            const data = await res.json();
            displayExportStatus(data);
        }
    } catch (err) {
        console.warn('Could not fetch export status:', err);
    }
}

const exportBtn = document.getElementById('export-request-btn');
if (exportBtn) {
    exportBtn.addEventListener('click', async () => {
        if (!currentUser) return;
        exportBtn.disabled = true;
        exportBtn.textContent = 'Requesting...';

        try {
            const idToken = await currentUser.getIdToken(true);
            const res = await fetch('/api/export/request', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${idToken}`
                },
                body: JSON.stringify({
                    userId: currentUser.uid,
                    userEmail: currentUser.email,
                    clientOS: 'Web'
                })
            });

            const data = await res.json();
            if (res.ok) {
                displayExportStatus(data);
            } else {
                alert('Export request failed: ' + (data.error || 'Unknown error'));
            }
        } catch (err) {
            alert('Network error requesting data export.');
        } finally {
            exportBtn.disabled = false;
            exportBtn.textContent = 'Download My Data (.zip)';
        }
    });
}

// --- GitHub Releases Fetching Logic ---
// A local copy of the newest release, used ONLY when the GitHub API is unreachable or rate-limited
// — an unauthenticated browser gets 60 requests/hour per IP, so this is a real case rather than a
// theoretical one. When the API does answer, its copy wins and this is discarded.
//
// Keep this in step with the newest published release. It is easy to forget, which is exactly why
// the merge below no longer trusts its position.
const pinnedReleases = {
    'track-me-android': [
        {
            tag_name: 'v1.9.5',
            name: 'TrackMe v1.9.5',
            published_at: '2026-12-07T00:00:00Z',
            body: [
                '1-Tap Activity Mode Selector: Pick Drive, Moto, Walk, Bike, Run, or Auto directly above the Start control.',
                '3-Ride Habit Bridge & First-Trip Export: Highlights first-trip insights and 1-tap Route Card sharing right from Home after rides #1 and #2.',
                'Private Trip-Ended Assurance: Optionally notify selected Trusted Watchers when you confirm ending a shared trip, with honest end-state views in the browser.',
                'Cleaner Interrupted-Ride Recovery & Battery Guard: Trims trailing indoor stillness on rescued trips, credits stats/reveals idempotently, and surfaces a 1-tap background battery exemption only when a trip was interrupted.',
                'Stability & Share Hardening: Fixes the Weekly Recap Share crash (`FileProvider` export path alignment), hardens all image/video/comparison/GPX share choosers, bounds cloud sync memory, guards Maps camera projection calls, and smoothly handles server rate-limit cooldowns.'
            ].join('\n\n')
        },
        {
            tag_name: 'v1.9.4',
            name: 'TrackMe v1.9.4',
            published_at: '2026-11-24T00:00:00Z',
            body: [
                'Hands-Free Auto-Start Conversion: Turn an indoor short test or post-commit discard straight into Continuous Trip Tracking for your next real trip.',
                'Calmer Stationary GPS Handling: Prevents false GPS-lost alerts during indoor stillness and enforces Android edge-to-edge compliance.',
                'Faster Live Share Viewer Conversion: Rider-personalized arrival context and mobile quick-download handoff on shared browser links.'
            ].join('\n\n')
        },
        {
            tag_name: 'v1.9.3',
            name: 'TrackMe v1.9.3',
            published_at: '2026-11-16T00:00:00Z',
            body: [
                '1-Tap Live Location Sharing: Share your live location straight from the Home screen or during any ride. Family and friends can follow your live path, speed, direction, and arrival countdown in any browser or inside the TrackMe app.',
                'Trusted Contacts (Zero Address-Book Access): Pair with up to 5 family members or close friends via a private one-time link. Your Trusted Contacts receive an instant notification the moment you start sharing — without TrackMe ever reading your phone contacts.',
                'Hands-Free Auto-Stop & Auto-Start (Continuous Trip Tracking): Opt in under Advanced Settings to automatically end trips when you arrive indoors (5, 10, 15, or 30 min window), trim out idle indoor time, and auto-start your next trip when you head back out.',
                'Smart Pause & Battery Defense: Clean paused indicator on live maps (no GPS zig-zags while stopped), 15s default live-share pulse, and automatic battery-saving cadence when your phone is low on power or no one is currently watching.',
                'Live & Group Ride History Markers: Completed rides now highlight Full/Partial Live Share and Group Ride segments directly on your history cards and interactive speed/altitude charts.'
            ].join('\n\n')
        },
        {
            tag_name: 'v1.9.0',
            name: 'TrackMe v1.9.0',
            published_at: '2026-10-23T00:00:00Z',
            body: [
                'Every Way You Move: Multi-modal tracking across Car Drive, Motorcycle, Walk, Cycling, Run & Auto with clean speedometers and route tracking.',
                'Floating PiP Speedometer: Discoverable 1-tap mini HUD keeps live speed and distance visible over Google Maps and navigation apps.',
                'Zero-Install Browser Live Share: Share live location links with family or friends without requiring them to install any app or create an account, now with real-time battery saver awareness.',
                'Post-Ride Reveal & Route Cards: Embedded route preview card with 1-tap social image export directly from completed rides.',
                'Indoor GPS Guidance: Helper hints during stationary starts and clean prompt to discard short indoor tests (<50m).'
            ].join('\n\n')
        },
        {
            tag_name: 'v1.8.6',
            name: 'TrackMe v1.8.6',
            published_at: '2026-09-02T17:54:30Z',
            body: [
                'My Progress is now a trail. Six levels earned by active minutes, each showing when you reached it and which activities got you there — all local, no account and no leaderboard.',
                'Imported GPX files no longer count toward levels or milestones, and importing the same track twice is refused even when the file came from another app.',
                'Home shows real figures instead of generic trends, This Week breaks distance down by activity, and Ride Together is one control instead of two.',
                'Auto-paused segments draw as solid lines, and route previews now match exported images exactly.'
            ].join('\n\n')
        },
        {
            tag_name: 'v1.8.4',
            name: 'TrackMe v1.8.4',
            published_at: '2026-08-22T16:11:39Z',
            body: [
                'Floating dashboard — your distance, pace and time stay on screen while you navigate in another app. Tap the home gesture mid-ride and TrackMe shrinks into a corner window instead of disappearing.',
                'Share images now match their preview exactly, and the stats panel is sized to fit its text instead of a fixed band.',
                'Fixes and polish across ride history and group rides.'
            ].join('\n\n')
        },
        {
            tag_name: 'v1.8.3',
            name: 'TrackMe v1.8.3',
            published_at: '2026-08-22T10:16:05Z',
            body: [
                'Fixes a startup crash that stopped the app from opening on fresh installs.',
                'Everything from 1.8.2: try the app during the walkthrough with real controls, a sample ride waiting in History on day one, and rebuilt intro screens.'
            ].join('\n\n')
        }
    ],
    'track-me-ios': [
        {
            tag_name: 'v1.9.5',
            name: 'TrackMe v1.9.5',
            published_at: '2026-12-07T00:00:00Z',
            body: [
                '1-Tap Activity Mode Selector: Pick Drive, Moto, Walk, Bike, Run, or Auto directly above the Start control.',
                'First-Trip Home Insights & Route Card Export: Highlights saved trip progress after rides #1 and #2 with 1-tap Route Card sharing.',
                'Private Trip-Ended Assurance: Optionally notify selected Trusted Watchers when you confirm ending a shared trip.',
                'Background GPS & Launch Reliability: Guards stationary CoreLocation pause storms indoors, avoids Swift Charts degenerate domains, prevents Firestore LevelDB locked-launch crashes, and trims stationary tails on recovered trips.',
                'Hardened Share Sheets & Localization: Uses atomic share-sheet payloads across Weekly Recap, templates, videos, and group invites, sanitizes GPX filenames, and adds localized rate-limit cooldown messaging.'
            ].join('\n\n')
        },
        {
            tag_name: 'v1.9.4',
            name: 'TrackMe v1.9.4',
            published_at: '2026-11-24T00:00:00Z',
            body: [
                'Hands-Free Auto-Start Conversion: Arm Continuous Trip Tracking right from a short indoor test or Home banner.',
                'Stationary GPS Dwell Accuracy: Timer-driven dwell evaluation keeps auto-end reliable while GPS throttling is active.',
                'Enhanced `/live/:id` Browser Experience: Faster open-in-app handoff and personalized arrival context.'
            ].join('\n\n')
        },
        {
            tag_name: 'v1.9.3',
            name: 'TrackMe v1.9.3',
            published_at: '2026-11-16T00:00:00Z',
            body: [
                '1-Tap Live Location Sharing: Start sharing your live location directly from the Home screen or during any ride. Friends and family can watch your live breadcrumb trail, speed, heading, and arrival ETA in any browser or inside the TrackMe app.',
                'Trusted Contacts (Zero Address-Book Access): Connect with up to 5 family members or close friends using a private invite link and send automatic push alerts when you share — with zero phone contacts permission.',
                'Hands-Free Auto-Stop & Auto-Start (Continuous Trip Tracking): Automatically completes your trip when you arrive indoors (5, 10, 15, or 30 min window), trims out stationary indoor time, and auto-starts your next trip when you head back out.',
                'Smart Pause & Battery Optimization: Shows a clear paused marker when stationary without plotting GPS drift zig-zags, defaults live-share updates to a battery-friendly 15s pulse, and slows down updates when battery is low.',
                'Live & Group Ride History Markers: View Full/Partial Live Share and Group Ride badges on ride cards plus shaded live-share intervals on speed and elevation charts.'
            ].join('\n\n')
        },
        {
            tag_name: 'v1.9.0',
            name: 'TrackMe v1.9.0',
            published_at: '2026-10-23T00:00:00Z',
            body: [
                'Every Way You Move: Multi-modal tracking across Drive, Moto, Walk, Bike, Run & Auto with real-time speed, pace, and altitude stats.',
                'Live Location Sharing in Browser: Share your live trip link with anyone; viewers watch in real-time in any mobile browser with battery saver and delayed update indicators.',
                'Post-Ride Celebration & Share: Embedded route card thumbnail on ride completion with direct 1-tap share.',
                'GPX import distance and moving time calculation fix, and stationary test discard prompt.'
            ].join('\n\n')
        },
        {
            tag_name: 'v1.8.6',
            name: 'TrackMe v1.8.6',
            published_at: '2026-09-02T17:49:35Z',
            body: [
                'My Progress becomes a trail, matching Android: six levels earned by active minutes, each showing when it was reached and which activities earned it.',
                'Your level now appears on your own avatar in Settings and Account, signed in or not.',
                'Imported GPX no longer counts toward levels or milestones, and duplicate imports are refused by a track fingerprint identical to Android\'s.',
                'The group-ride screens are translated into all six supported languages for the first time.'
            ].join('\n\n')
        },
        {
            tag_name: 'v1.8.3',
            name: 'TrackMe v1.8.3',
            published_at: '2026-08-22T10:16:05Z',
            body: [
                'Version alignment with Android 1.8.3.',
                'Everything from 1.8.2: try the app during the walkthrough with real controls, a sample ride waiting in History on day one, and rebuilt intro screens.'
            ].join('\n\n')
        }
    ]
};

function normalizeReleaseTag(tag) {
    return String(tag || '').trim().replace(/^v/i, '');
}

function mergePinnedReleases(repoName, releases) {
    const pinned = pinnedReleases[repoName] || [];
    const pinnedTags = new Set(pinned.map(release => normalizeReleaseTag(release.tag_name)));
    const merged = [...pinned, ...releases.filter(release => !pinnedTags.has(normalizeReleaseTag(release.tag_name)))];

    // Sort by publish date, newest first — never by source.
    //
    // Pinned entries used to be prepended unconditionally, so the hardcoded fallback always landed
    // at index 0, and index 0 is the row that renders expanded. The moment a newer release shipped
    // without someone remembering to update the constant above, the page showed the OLD version at
    // the top with the OLD notes open — which is exactly what happened before 1.7.3.
    //
    // Ordering by date means a stale constant can now only ever be missing, never misleading.
    return merged.sort((a, b) => new Date(b.published_at) - new Date(a.published_at));
}

function escapeReleaseText(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function setupReleaseTabs() {
    const tabList = document.querySelector('.tabs[role="tablist"]');
    if (!tabList) return;

    const tabs = Array.from(tabList.querySelectorAll('[role="tab"]'));
    const activateTab = (selectedTab, moveFocus = false) => {
        tabs.forEach(tab => {
            const isSelected = tab === selectedTab;
            const panel = document.getElementById(tab.dataset.target);
            tab.classList.toggle('active', isSelected);
            tab.setAttribute('aria-selected', String(isSelected));
            tab.tabIndex = isSelected ? 0 : -1;
            if (panel) panel.hidden = !isSelected;
        });
        if (moveFocus) selectedTab.focus();
    };

    tabs.forEach((tab, index) => {
        tab.addEventListener('click', () => activateTab(tab));
        tab.addEventListener('keydown', event => {
            const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
            if (!keys.includes(event.key)) return;
            event.preventDefault();

            let nextIndex = index;
            if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
            if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
            if (event.key === 'Home') nextIndex = 0;
            if (event.key === 'End') nextIndex = tabs.length - 1;
            activateTab(tabs[nextIndex], true);
        });
    });

    activateTab(tabs.find(tab => tab.getAttribute('aria-selected') === 'true') || tabs[0]);
}

async function fetchReleases(repoName, containerId, emptyMessage = 'No public releases yet.') {
    const container = document.getElementById(containerId);
    if (!container) return;

    let releases = mergePinnedReleases(repoName, []);
    try {
        const res = await fetch(`https://api.github.com/repos/devshvms/${repoName}/releases`);
        if (!res.ok) throw new Error('Failed to fetch releases');
        releases = mergePinnedReleases(repoName, await res.json());
    } catch (err) {
        console.warn(`Could not fetch releases for ${repoName}:`, err);
        if (releases.length === 0) {
            container.innerHTML = '<p class="release-empty">Release history is temporarily unavailable.</p>';
            return;
        }
    }

    if (releases.length === 0) {
        container.innerHTML = `<p class="release-empty">${escapeReleaseText(emptyMessage)}</p>`;
        return;
    }

    container.innerHTML = releases.map((release, index) => {
        const isActive = index === 0;
        const version = escapeReleaseText(release.tag_name);
        const releaseName = escapeReleaseText(release.name || release.tag_name);
        const date = new Date(release.published_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
        const bodyHtml = release.body
            ? escapeReleaseText(release.body).split('\n\n').map(paragraph => `<p>${paragraph.replace(/\n/g, '<br>')}</p>`).join('')
            : '<p>No release notes provided.</p>';

        return `
            <article class="release-card ${isActive ? 'active' : ''}">
                <button class="release-header" type="button" aria-expanded="${isActive ? 'true' : 'false'}">
                    <span><strong>${version}</strong><span>${releaseName}</span><small>${date}</small></span>
                    <span class="release-toggle-icon" aria-hidden="true">&#9662;</span>
                </button>
                <div class="release-body">
                    ${bodyHtml}
                </div>
            </article>
        `;
    }).join('');

    container.querySelectorAll('.release-header').forEach(header => {
        header.addEventListener('click', () => {
            const currentCard = header.closest('.release-card');
            const wasActive = currentCard.classList.contains('active');

            container.querySelectorAll('.release-card').forEach(card => {
                card.classList.remove('active');
                const cardHeader = card.querySelector('.release-header');
                if (cardHeader) cardHeader.setAttribute('aria-expanded', 'false');
            });

            if (!wasActive) {
                currentCard.classList.add('active');
                header.setAttribute('aria-expanded', 'true');
            }
        });
    });
}

function initReleases() {
    setupReleaseTabs();
    fetchReleases('track-me-android', 'dynamic-android-releases');
    fetchReleases(
        'track-me-ios',
        'dynamic-ios-releases',
        'iOS release notes will appear here as they are published. The latest App Store release is v1.9.5.'
    );
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initReleases);
} else {
    initReleases();
}
