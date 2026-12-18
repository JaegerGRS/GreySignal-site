# Generates all Grey Signal pages from shared header/footer.
# Defaults to the public site https://greysignal.uk. Pass -Origin to build for another HTTPS URL.
param([string]$Origin = '')
$YT = 'https://www.youtube.com/@Grey_Signal'
$SUB = "${YT}?sub_confirmation=1"
$TWITCH = 'https://www.twitch.tv/grey_signal'
$OUT = $PSScriptRoot
if (-not $Origin) { $Origin = 'https://greysignal.uk' }
$ORIGIN = $Origin.TrimEnd('/')
$utf8 = New-Object System.Text.UTF8Encoding($false)

$NAV = @(@('index.html','home','Home'), @('videos.html','videos','Transmissions'), @('ops.html','ops','Ops'), @('rig.html','rig','Rig'), @('about.html','about','About Grey'), @('contact.html','contact','Contact'))

function Page($file, $key, $title, $desc, $body, $extraScript = '', $noindex = $false) {
  if ($title.Length -gt 60) { throw "Title over 60 characters: $file" }
  if ($desc.Length -gt 155) { throw "Description over 155 characters: $file" }
  $canon = if ($file -eq 'index.html') { "$ORIGIN/" } else { "$ORIGIN/$file" }
  $robots = if ($noindex) { 'noindex, nofollow' } else { 'index, follow, max-image-preview:large' }
  $base = if ($file -eq '404.html') { '<base href="/">' } else { '' }
  $ogImage = "$ORIGIN/assets/og-image.png"
  $ogAlt = 'Grey Signal: tactical shooters and FPS games, good comms and bad decisions'
  $crumb = ''
  if (-not $noindex -and $file -ne 'index.html') {
    $crumbName = ($title -split [string][char]0x2014)[0].Trim()
    $bc = [ordered]@{
      '@context' = 'https://schema.org'
      '@type' = 'BreadcrumbList'
      itemListElement = @(
        [ordered]@{ '@type' = 'ListItem'; position = 1; name = 'Home'; item = "$ORIGIN/" },
        [ordered]@{ '@type' = 'ListItem'; position = 2; name = $crumbName; item = $canon }
      )
    }
    $crumb = '<script type="application/ld+json">' + ($bc | ConvertTo-Json -Depth 6 -Compress) + '</script>'
  }
  $links = ($NAV | ForEach-Object { "<a href=`"$($_[0])`" data-nav=`"$($_[1])`">$($_[2])</a>" }) -join "`n        "
  $html = @"
<!doctype html>
<html lang="en-GB">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>$title</title>
  <meta name="description" content="$desc">
  <meta name="robots" content="$robots">
  <link rel="canonical" href="$canon">
  $base
  <meta name="theme-color" content="#101113">
  <meta name="color-scheme" content="dark">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180">
  <link rel="manifest" href="/site.webmanifest">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Grey Signal">
  <meta property="og:locale" content="en_GB">
  <meta property="og:title" content="$title">
  <meta property="og:description" content="$desc">
  <meta property="og:url" content="$canon">
  <meta property="og:image" content="$ogImage">
  <meta property="og:image:type" content="image/png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="$ogAlt">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="$title">
  <meta name="twitter:description" content="$desc">
  <meta name="twitter:image" content="$ogImage">
  <meta name="twitter:image:alt" content="$ogAlt">
  <link rel="preload" href="assets/fonts/anton-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="assets/style.css">
  $crumb
</head>
<body data-page="$key">
  <a class="skip" href="#main">Skip to content</a>
  <div class="progress" id="progress" aria-hidden="true"></div>
  <div class="topline">
    <div class="wrap topline-inner">
      <div class="topline-left"><span class="live-dot" aria-hidden="true"></span><span>Signal found · Channel open</span></div>
      <div class="topline-right">Tactical shooters / FPS / questionable decisions</div>
    </div>
  </div>
  <header>
    <nav class="wrap nav" aria-label="Main navigation">
      <a class="brand" href="index.html" aria-label="Grey Signal home">
        <img class="brand-mark" src="assets/logo.png" alt="" width="43" height="43">
        <span class="brand-name">Grey<span>Signal</span></span>
      </a>
      <button class="menu-toggle" id="menuToggle" aria-expanded="false" aria-controls="navLinks">Menu</button>
      <div class="nav-links" id="navLinks">
        $links
        <a class="button" href="$SUB" target="_blank" rel="noopener">Subscribe <span class="arrow" aria-hidden="true">↗</span></a>
      </div>
    </nav>
  </header>
  <main id="main">
$body
  </main>
  <footer>
    <div class="wrap footer-inner">
      <div class="footer-note"><b>GREY SIGNAL</b> / Tactical gaming. Un-tactical outcomes.</div>
      <div class="footer-links">
        <a href="$YT/videos" target="_blank" rel="noopener">Videos ↗</a>
        <a href="$YT/shorts" target="_blank" rel="noopener">Shorts ↗</a>
        <a href="$TWITCH" target="_blank" rel="noopener">Twitch ↗</a>
        <a href="about.html">About</a>
        <a href="https://jaethetech.com" target="_blank" rel="noopener">JaeTheTech (main channel)</a>
        <a href="https://jaegergrs.com" target="_blank" rel="noopener">Made by Jaeger Stratton, professional site</a>
      </div>
      <div class="copyright">© <span id="year">2026</span> Grey Signal</div>
    </div>
    <p class="mature-note">Content note: Grey Signal may feature fictional violence, warfare, blood, strong language and intense themes. Viewer discretion is advised.</p>
  </footer>
  <button class="to-top" id="toTop" aria-label="Back to top">↑</button>
  <script src="assets/main.js"></script>$extraScript
</body>
</html>
"@
  [IO.File]::WriteAllText("$OUT\$file", $html, $utf8)
}

function Hero($crumb, $h1, $text) {
@"
    <section class="page-hero"><div class="wrap">
      <div class="crumbs"><a href="index.html">Home</a> / $crumb</div>
      <div class="eyebrow">$crumb</div>
      $h1
      <p>$text</p>
    </div></section>
"@
}

function Heading($eyebrow, $h2, $p = '') {
  $pp = if ($p) { "<p>$p</p>" } else { '' }
@"
<div class="section-heading reveal">
          <div><div class="eyebrow">$eyebrow</div><h2>$h2</h2></div>
          $pp
        </div>
"@
}

function Band {
@"
    <section class="section"><div class="wrap">
      <div class="channel-band reveal">
        <div>
          <div class="eyebrow">Transmission received</div>
          <h2>Come for the game. <em>Stay for the chaos.</em></h2>
          <p>I'm Grey. If tactical shooters, FPS games and operations gone sideways sound like your kind of thing, the channel's waiting for you.</p>
        </div>
        <div class="band-action">
          <img src="assets/subscribe.png" alt="Grey Signal subscribe badge" width="96" height="96" loading="lazy" decoding="async">
          <a class="button" href="$SUB" target="_blank" rel="noopener">Join the fireteam <span class="arrow" aria-hidden="true">↗</span></a>
        </div>
      </div>
    </div></section>
"@
}

function Clip($cat, $tag, $label, $title, $desc, $href, $img, $pos = 'center') {
  "<a class=`"clip reveal`" data-cat=`"$cat`" href=`"$href`" target=`"_blank`" rel=`"noopener`"><div class=`"thumb`" style=`"--bg:url('$img');background-position:$pos`"><em>$tag</em></div><div class=`"clip-body`"><small>$label</small><h3>$title</h3><p>$desc</p></div></a>"
}

$accent = { param($a, $b) "<h1>$a <span class='accent' style='display:inline'>$b</span></h1>" }

# ---------------- HOME ----------------
$tick = ((1..4) | ForEach-Object { '<span>Tactical shooters <b>●</b> Close calls <b>●</b> Questionable plans <b>●</b> Good comms <b>●</b></span>' }) -join "`n      "
$homeBody = @"
    <img class="channel-banner" src="assets/banner-strip.jpg" alt="Grey Signal — Tactical Shooters, FPS, Operations" width="1920" height="520" fetchpriority="high" decoding="async">

    <section class="hero">
      <div class="wrap hero-grid">
        <div>
          <div class="eyebrow">Your friendly neighbourhood fireteam</div>
          <h1><span>Good comms.</span><span>Bad</span><span class="accent">Decisions.</span></h1>
          <p class="hero-copy">Welcome to Grey Signal. I'm Grey. If you're into <strong>tactical shooters</strong>, <strong>FPS games</strong> and the occasional operation that goes completely wrong, you're in the right place.</p>
          <div class="hero-actions">
            <a class="button" href="$TWITCH" target="_blank" rel="noopener">Watch on Twitch <span class="arrow" aria-hidden="true">↗</span></a>
            <a class="button button-secondary" href="$YT" target="_blank" rel="noopener">YouTube <span class="arrow" aria-hidden="true">↗</span></a>
            <a class="text-link" href="#briefing">Check the briefing <span aria-hidden="true">↓</span></a>
          </div>
          <div class="hero-note"><b aria-hidden="true">✱</b> No perfect runs. Just good stories.</div>
        </div>
        <div class="artboard" id="artboard" role="img" aria-label="Operator silhouette inside a targeting reticle">
          <div class="scan"></div>
          <div class="art-top"><span class="tag"><i></i>Signal active</span><span>GS / 001</span></div>
          <svg class="map-lines" viewBox="0 0 600 400" preserveAspectRatio="none" fill="none" stroke="#f2f0e9" stroke-width="1" aria-hidden="true">
            <path d="M0 60C80 20 150 100 240 60S400 20 600 70"/><path d="M0 100C80 60 160 140 250 100S410 60 600 110"/>
            <path d="M0 140C90 100 160 180 260 140S420 100 600 150"/><path d="M0 180C90 140 170 220 270 180S430 140 600 190"/>
            <path d="M0 220C90 180 170 260 270 220S430 180 600 230"/><path d="M0 260C90 220 170 300 270 260S430 220 600 270"/>
            <path d="M0 300C90 260 170 340 270 300S430 260 600 310"/>
          </svg>
          <div class="reticle-wrap" id="reticleWrap"><div class="reticle"></div></div>
          <svg class="silhouette" viewBox="0 0 230 305" aria-hidden="true">
            <path d="M62 62Q62 18 115 18Q168 18 168 62L172 84H58Z" fill="#17181a" stroke="#4a4b4e" stroke-width="2"/>
            <rect x="82" y="68" width="66" height="14" fill="#ff5a1f" opacity=".85"/>
            <path d="M58 100L172 100L205 150L190 215L168 205L172 160L160 230H70L58 160L62 205L40 215L25 150Z" fill="#2a2b2e" stroke="#4a4b4e" stroke-width="2"/>
            <rect x="92" y="118" width="46" height="62" fill="#191a1d" stroke="#ff5a1f" stroke-opacity=".5"/>
            <path d="M70 230H112V292H68ZM118 230H160L164 292H120Z" fill="#242528" stroke="#4a4b4e" stroke-width="2"/>
          </svg>
          <div class="edge-label">LAT 51.50 / LON 00.12</div>
          <div class="art-caption">
            <div><small>Mission status</small><strong id="missionStatus">Plan: Adapting</strong></div>
            <div class="coord">Comms: Good<br><span id="planStatus">Plan: TBD</span></div>
          </div>
        </div>
      </div>
    </section>

    <div class="ticker" aria-hidden="true"><div class="ticker-track">
      $tick
    </div></div>

    <div class="wrap stats reveal">
      <div class="stat"><strong data-count="100" data-suffix="%">0</strong><span>Commitment</span></div>
      <div class="stat"><strong data-count="404" data-suffix="">0</strong><span>Plans not found</span></div>
      <div class="stat"><strong data-count="1" data-suffix=" in 3">0</strong><span>Ops go sideways</span></div>
      <div class="stat"><strong data-count="0" data-suffix="">0</strong><span>Perfect runs</span></div>
    </div>

    <section class="section" id="briefing"><div class="wrap">
        $(Heading 'The briefing' "What we're <em>getting into.</em>" "Drop in for the tactics. Stay for the moment the plan meets reality. There's always a story in the debrief.")
        <div class="cards">
          <article class="card reveal" data-index="01"><div class="card-top"><span>01 / The mission</span><span class="card-icon" aria-hidden="true">⌖</span></div><div><h3>Tactical by nature.</h3><p>Squad plays, smart moves, and the occasional "did anyone bring a plan?"</p></div></article>
          <article class="card reveal" data-index="02"><div class="card-top"><span>02 / The contact</span><span class="card-icon" aria-hidden="true">↗</span></div><div><h3>FPS. Full send.</h3><p>Fast decisions, close calls, and the kind of chaos you can only laugh about afterward.</p></div></article>
          <article class="card reveal" data-index="03"><div class="card-top"><span>03 / The debrief</span><span class="card-icon" aria-hidden="true">✱</span></div><div><h3>That's going in the edit.</h3><p>When the op goes completely sideways, at least the footage is good.</p></div></article>
        </div>
    </div></section>

    <section class="section"><div class="wrap">
        $(Heading 'Incoming transmissions' 'Latest <em>intel.</em>' 'Fresh footage from the field. Hit the channel for the full archive.')
        <div class="feed">
          $(Clip 'videos' 'OP 01' 'Videos' 'Welcome to Grey Signal' 'The briefing before the briefing. Meet the channel.' "$YT/videos" 'welcome.jpg')
          $(Clip 'shorts' 'SHORTS' 'Shorts' 'Close calls, quick cuts' 'The best (and worst) moments in under a minute.' "$YT/shorts" 'banner-strip.jpg')
          $(Clip 'live' 'LIVE' 'Twitch' 'Live ops, live chaos' 'Squad up in chat and watch the plan fall apart in real time.' $TWITCH 'welcome.jpg' 'left')
        </div>
        <div class="feed-more"><a class="button button-secondary" href="videos.html">All transmissions <span class="arrow" aria-hidden="true">→</span></a></div>
    </div></section>

$(Band)
"@
$ldObj = [ordered]@{
  '@context' = 'https://schema.org'
  '@graph' = @(
    [ordered]@{ '@type' = 'WebSite'; '@id' = "$ORIGIN/#website"; url = "$ORIGIN/"; name = 'Grey Signal'; description = 'Tactical shooters, FPS games and operations gone sideways.'; inLanguage = 'en-GB'; publisher = [ordered]@{ '@id' = "$ORIGIN/#organization" } },
    [ordered]@{ '@type' = 'Organization'; '@id' = "$ORIGIN/#organization"; name = 'Grey Signal'; url = "$ORIGIN/"; logo = [ordered]@{ '@type' = 'ImageObject'; url = "$ORIGIN/assets/logo.png" }; sameAs = @($TWITCH, 'https://www.youtube.com/@Grey_Signal', 'https://jaegergrs.com') }
  )
}
$ld = '<script type="application/ld+json">' + ($ldObj | ConvertTo-Json -Depth 8 -Compress) + '</script>'
Page 'index.html' 'home' 'Grey Signal — Tactical FPS, questionable plans' 'Welcome to Grey Signal. Tactical shooters, FPS games, and the occasional operation that goes completely wrong.' $homeBody $ld

# ---------------- VIDEOS ----------------
$videos = @"
$(Hero 'Transmissions' (& $accent 'All' 'intel.') 'Everything Grey Signal in one place. Filter by format, then jump straight to the channel.')
    <section class="section"><div class="wrap">
      <div class="hero-banner reveal"><img src="assets/welcome.jpg" alt="Welcome to Grey Signal — Tactical Shooters, FPS Games" width="1400" height="788" loading="lazy" decoding="async"></div>
      <h2 class="sr-only">Channel links</h2>
      <div class="filters" role="group" aria-label="Filter transmissions" style="margin-top:26px">
        <button class="chip on" data-filter="all" aria-pressed="true">All</button><button class="chip" data-filter="videos" aria-pressed="false">Videos</button>
        <button class="chip" data-filter="shorts" aria-pressed="false">Shorts</button><button class="chip" data-filter="live" aria-pressed="false">Live</button>
      </div>
      <div class="feed">
        $(Clip 'videos' 'VIDEOS' 'Videos' 'The full archive' 'Every upload, newest first, on the channel.' "$YT/videos" 'welcome.jpg')
        $(Clip 'shorts' 'SHORTS' 'Shorts' 'Under a minute of chaos' 'Quick clips, close calls and bad decisions.' "$YT/shorts" 'banner-strip.jpg')
        $(Clip 'live' 'LIVE' 'Streams' 'Past broadcasts' 'Catch up on streams you missed.' "$YT/streams" 'welcome.jpg' 'right')
        $(Clip 'videos' 'PLAYLISTS' 'Videos' 'Playlists' 'Series and sessions grouped by game.' "$YT/playlists" 'banner-strip.jpg' 'left')
        $(Clip 'live' 'TWITCH' 'Live' 'Live on Twitch' 'Join chat and squad up in real time.' $TWITCH 'welcome.jpg' 'left')
        $(Clip 'videos' 'COMMUNITY' 'Videos' 'Community posts' 'Polls, updates and behind the scenes.' "$YT/community" 'welcome.jpg')
      </div>
      <p class="note-small">Tip: once you have specific video links, swap them into build.ps1 so each card points to its own upload.</p>
    </div></section>
$(Band)
"@
Page 'videos.html' 'videos' 'Transmissions — Grey Signal' 'Videos, Shorts, streams and live Twitch sessions from Grey Signal, a tactical shooter and FPS channel.' $videos

# ---------------- OPS ----------------
$ops = @"
$(Hero 'Ops' (& $accent 'The' 'ops room.') 'Tools for the tactically unprepared: a plan generator, the broadcast schedule and a loadout of house rules.')
    <section class="section"><div class="wrap split">
      <div class="panel reveal">
        <div class="eyebrow">Plan generator</div>
        <h2>Need a plan? Here's a bad one.</h2>
        <div class="plan-out" id="planOut" aria-live="polite"><b>Awaiting orders</b><p>Press the button to receive a questionable plan.</p></div>
        <button class="button" id="planBtn" type="button">Generate plan <span class="arrow" aria-hidden="true">↻</span></button>
      </div>
      <div class="panel reveal">
        <div class="eyebrow">Op schedule</div>
        <h2>When to tune in.</h2>
        <ul class="sched" id="sched">
          <li data-day="2"><span class="day">TUE</span><span>Squad ops · Tactical shooters</span><span class="tag">Live</span></li>
          <li data-day="4"><span class="day">THU</span><span>Ranked, reckless and loud</span><span class="tag">Live</span></li>
          <li data-day="6"><span class="day">SAT</span><span>Full-send weekend session</span><span class="tag">Live</span></li>
          <li data-day="0"><span class="day">SUN</span><span>Edit drop · New video</span><span class="tag">Upload</span></li>
        </ul>
        <p class="note-small">Schedule is a guide. Plans change. See: everything else.</p>
      </div>
    </div></section>
    <section class="section"><div class="wrap">
      $(Heading 'Standing orders' 'House <em>rules.</em>')
      <div class="loadout">
        <article class="card reveal" data-index="01"><div class="card-top"><span>Rule 01</span></div><div><h3>Comms first.</h3><p>Call it out. Even if the call is wrong.</p></div></article>
        <article class="card reveal" data-index="02"><div class="card-top"><span>Rule 02</span></div><div><h3>Be kind.</h3><p>Chaos is fun. Toxicity isn't.</p></div></article>
        <article class="card reveal" data-index="03"><div class="card-top"><span>Rule 03</span></div><div><h3>Plan loosely.</h3><p>Adapt or get flanked.</p></div></article>
        <article class="card reveal" data-index="04"><div class="card-top"><span>Rule 04</span></div><div><h3>Clip it.</h3><p>If it's funny, it's going in the edit.</p></div></article>
      </div>
    </div></section>
$(Band)
"@
Page 'ops.html' 'ops' 'Ops — Grey Signal' 'Plan generator, stream schedule and house rules.' $ops '' $true


# ---------------- RIG ----------------
$rigBody = @"
$(Hero 'Rig' (& $accent 'The' 'rig.') 'Live specs straight from the PC I play and stream on. This page updates itself automatically.')
    <section class="page-hero" style="padding:0;border:0;background:none"><div class="wrap"><div id="rigStatus" class="rig-status" role="status">Checking the signal...</div></div></section>
    <section class="section"><div class="wrap">
      <div class="rig-grid" id="rigCards"></div>
    </div></section>
    <section class="section" id="rigLiveWrap" hidden><div class="wrap">
      $(Heading 'Live telemetry' 'Right <em>now.</em>' '<span id="rigLiveHint">Load and temperatures straight from the PC.</span>')
      <div class="rig-live" id="rigLive"></div>
    </div></section>
    <section class="section" id="rigDrivesWrap" hidden><div class="wrap">
      $(Heading 'Storage' 'Every <em>drive.</em>')
      <ul class="drives" id="rigDrives"></ul>
    </div></section>
    <section class="section" id="rigGearWrap" hidden><div class="wrap">
      $(Heading 'Gear' 'The <em>kit.</em>')
      <ul class="drives" id="rigGear"></ul>
    </div></section>
    <section class="section"><div class="wrap"><p class="rig-note">Specs are read automatically from my PC. Only hardware details are shared: no personal information, no files, no network details.</p></div></section>
$(Band)
"@
Page 'rig.html' 'rig' 'The Rig — Grey Signal' 'Live PC specs and telemetry from the Grey Signal gaming rig.' $rigBody '<script src="assets/rig.js"></script>'
# ---------------- ABOUT ----------------
$about = @"
$(Hero 'About Grey' (& $accent "Who's on" 'comms?') 'A tactical-shooter fan with a mic, a headset and a plan that rarely survives first contact.')
    <section class="section"><div class="wrap split">
      <div class="reveal">
        $(Heading 'The story so far' 'Field <em>log.</em>')
        <ul class="timeline">
          <li><small>Signal found</small><h3>Channel online</h3><p>Grey Signal goes live: tactical shooters, FPS games and operations.</p></li>
          <li><small>First contact</small><h3>Plans meet reality</h3><p>The first ops go sideways. The footage is great.</p></li>
          <li><small>Now</small><h3>Fireteam growing</h3><p>New uploads, shorts and live sessions. Join the squad.</p></li>
        </ul>
      </div>
      <div class="panel reveal">
        <div class="eyebrow">Rules of engagement</div>
        <div class="rules" style="grid-template-columns:1fr;margin-top:18px">
          <details open><summary>Who is Grey?</summary><p>The voice behind the channel. Tactical-shooter fan, questionable decision maker.</p></details>
          <details><summary>What games?</summary><p>Tactical shooters, FPS games and operations. If it rewards teamwork and punishes overconfidence, it's probably on the list.</p></details>
          <details><summary>Can I squad up?</summary><p>Absolutely. Join the stream chat, say hello, and keep it friendly.</p></details>
          <details><summary>Is it family friendly?</summary><p>Not necessarily. Content may include fictional violence, warfare, blood, strong language and intense themes.</p></details>
        </div>
      </div>
    </div></section>
    <section class="section"><div class="wrap"><p class="quote reveal">"Good comms. <em>Bad decisions.</em> No perfect runs. Just good stories."</p></div></section>
$(Band)
"@
Page 'about.html' 'about' 'About Grey — Grey Signal' 'About Grey and the Grey Signal channel.' $about

# ---------------- CONTACT ----------------
$contact = @"
$(Hero 'Contact' (& $accent 'Open a' 'channel.') 'Business, collabs, or just saying hello. Pick a frequency.')
    <section class="section"><div class="wrap">
      <h2 class="sr-only">Where to find Grey</h2>
      <div class="channel-cards">
        <a class="card reveal" href="$YT" target="_blank" rel="noopener" data-index="YT"><div class="card-top"><span>Primary</span><span class="card-icon" aria-hidden="true">▶</span></div><div><h3>YouTube</h3><p>@Grey_Signal — videos, shorts and streams.</p></div></a>
        <a class="card reveal" href="$TWITCH" target="_blank" rel="noopener" data-index="TV"><div class="card-top"><span>Live</span><span class="card-icon" aria-hidden="true">●</span></div><div><h3>Twitch</h3><p>grey_signal — live ops and chat.</p></div></a>
        <a class="card reveal" href="$SUB" target="_blank" rel="noopener" data-index="+"><div class="card-top"><span>Join</span><span class="card-icon" aria-hidden="true">✱</span></div><div><h3>Subscribe</h3><p>Join the fireteam in one click.</p></div></a>
      </div>
      <div class="panel reveal">
        <div class="eyebrow">Send a transmission</div>
        <h2>Message Grey.</h2>
        <form class="form" id="contactForm" novalidate>
          <label>Name<input name="name" autocomplete="name" maxlength="80" required></label>
          <label>Your email (so Grey can reply)<input type="email" name="email" autocomplete="email" maxlength="254" required></label>
          <div class="hp" aria-hidden="true"><label>Leave this empty<input type="text" name="website" tabindex="-1" autocomplete="off"></label></div>
          <input type="hidden" name="t" id="formTime">
          <label>Topic<select name="topic"><option>Collab</option><option>Business</option><option>Feedback</option><option>Just saying hi</option></select></label>
          <label>Message<textarea name="message" rows="5" maxlength="5000" required></textarea></label>
          <button class="button" type="submit">Transmit <span class="arrow" aria-hidden="true">↗</span></button>
          <div class="form-msg" id="formMsg" role="status"></div>
        </form>
      </div>
    </div></section>
"@
Page 'contact.html' 'contact' 'Contact — Grey Signal' 'Get in touch with Grey Signal.' $contact
# ---------------- 404 ----------------
$nf = @"
$(Hero '404' (& $accent 'Signal' 'lost.') 'That page does not exist, or it was moved. Check the frequency and try again.')
    <section class="section"><div class="wrap"><div class="hero-actions" style="margin-top:0">
      <a class="button" href="/index.html">Back to base <span class="arrow" aria-hidden="true">→</span></a>
      <a class="button button-secondary" href="/videos.html">Transmissions</a>
      <a class="button button-secondary" href="/contact.html">Report a problem</a>
    </div></div></section>
"@
Page '404.html' '404' 'Signal lost — Grey Signal' 'Page not found.' $nf '' $true

# ---------------- robots + sitemap ----------------
$sitemapRef = if ($ORIGIN) { "`nSitemap: $ORIGIN/sitemap.xml" } else { '' }
$robots = "User-agent: *`nAllow: /`nDisallow: /admin`nDisallow: /api/$sitemapRef`n"
[IO.File]::WriteAllText("$OUT\robots.txt", $robots, $utf8)
if ($ORIGIN) {
  $today = (Get-Date).ToString('yyyy-MM-dd')
  # ops (noindex) and the 404 page are deliberately left out of the sitemap.
  $urls = @('', 'videos.html', 'rig.html', 'about.html', 'contact.html') | ForEach-Object { "  <url><loc>$ORIGIN/$_</loc><lastmod>$today</lastmod></url>" }
  [IO.File]::WriteAllText("$OUT\sitemap.xml", "<?xml version=`"1.0`" encoding=`"UTF-8`"?>`n<urlset xmlns=`"http://www.sitemaps.org/schemas/sitemap/0.9`">`n$($urls -join "`n")`n</urlset>`n", $utf8)
} elseif (Test-Path "$OUT\sitemap.xml") {
  Remove-Item "$OUT\sitemap.xml"
}

$manifest = [ordered]@{
  name = 'Grey Signal'
  short_name = 'Grey Signal'
  description = 'Tactical shooters, FPS games and operations gone sideways.'
  start_url = '/'
  scope = '/'
  display = 'browser'
  background_color = '#101113'
  theme_color = '#101113'
  icons = @(
    [ordered]@{ src = '/apple-touch-icon.png'; sizes = '180x180'; type = 'image/png' },
    [ordered]@{ src = '/favicon-32.png'; sizes = '32x32'; type = 'image/png' },
    [ordered]@{ src = '/favicon.svg'; sizes = 'any'; type = 'image/svg+xml' }
  )
}
[IO.File]::WriteAllText("$OUT\site.webmanifest", (($manifest | ConvertTo-Json -Depth 6) + "`n"), $utf8)
'built'