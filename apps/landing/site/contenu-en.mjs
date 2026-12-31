// English content of the PALMI site, served under /en/ (issue #178): a faithful mirror of contenu-fr.mjs.
// Same rule: no invented fact. Paths are translated; each page pairs with its French twin through hreflang.
import { cards, esc, points, prose, table } from './composants.mjs'
import { LIENS, lienInstallation } from './textes.mjs'
import { TARIFS as T, bouton, boutonsAttente, eur, MENTION_MCP, formulaireTarifs, mensuelCloud, niveauxSupport, SUPPORT } from './tarifs.mjs'

const L = 'en'
const a = (href, text) => href.startsWith('http') ? `<a href="${href}" rel="noopener">${text}</a>` : `<a href="${href}">${text}</a>`
const YES = 'Yes'
const NO = 'No'

const SYSTEMS = table(['System', 'Supported versions', 'Architectures'], [
  ['Windows', 'Windows 10 and 11, Windows Server', 'x64; Windows 11 on ARM64'],
  ['Linux', 'Debian 12 and 13, Ubuntu 24.04 and 26.04 (.deb package); Rocky Linux 9, AlmaLinux 9, Fedora 44 and 45 (.rpm package), with systemd', 'x86_64, aarch64'],
  ['macOS', 'The two latest major versions', 'Apple Silicon and Intel'],
  ['Android', 'Android 10 or later, for attended support', 'Phones and tablets']
], 'Systems supported by the PALMI agent')

export const EN = {
  accueil: {
    path: '/en/',
    crumb: 'Home',
    title: 'PALMI · Open source RMM with remote control for MSPs',
    description: 'PALMI, an open source RMM under AGPL-3.0: remote control, scripts, deployments and Windows event logs, for MSPs and IT departments.',
    resume: 'Open-source console to manage and remotely control your fleet.'
  },

  fonctionnalites: {
    path: '/en/features/',
    crumb: 'Features',
    title: 'PALMI features · Open-source remote control and device management',
    description: 'Inventory, remote desktop and terminal, scripts, deployments, Windows updates and event logs, audit log: every feature of PALMI.',
    kick: 'Features',
    h1: 'Everything you do on a computer, from the console.',
    lede: 'PALMI is an open-source web console that brings together fleet inventory, remote control, scripts, software deployment, Windows updates and Windows event logs. Actions on the fleet go through the agent installed on the device and leave a trace in the organization’s audit log. Every feature is included; none is held back.',
    resume: 'Every console feature, on one device or on a group.',
    body: [
      {
        kick: 'Know your fleet',
        title: 'What does the console know about each device?',
        body: cards([
          { icon: 'i-inventory-2', title: 'Fleet inventory', text: 'Hardware, system, disks, network and installed software of each device, organized by group.', href: '/en/features/inventory/' },
          { icon: 'i-computer', title: 'Agent and enrollment', text: 'One enrollment token, one install command, and the device shows up in the console.', href: '/en/features/agent/' }
        ], L, { two: true })
      },
      {
        kick: 'Take action',
        title: 'How do you work on a device remotely?',
        alt: true,
        body: cards([
          { icon: 'i-screen-share', title: 'Remote desktop', text: 'Take control of the screen from the browser, with consent set per group.', href: '/en/features/remote-desktop/' },
          { icon: 'i-terminal', title: 'Remote terminal', text: 'PowerShell, cmd, sh or Bash, as SYSTEM or as the signed-in user, with the session recorded.', href: '/en/features/remote-terminal/' },
          { icon: 'i-folder-open', title: 'File transfer', text: 'Browse, upload and download files, with a hash checked end to end.', href: '/en/features/file-transfer/' }
        ], L)
      },
      {
        kick: 'Automate',
        title: 'How do you act on many devices at once?',
        body: cards([
          { icon: 'i-terminal', title: 'Scripts', text: 'A script library per organization, run on a selection or a group, with results per device.', href: '/en/features/scripts/' },
          { icon: 'i-sync', title: 'Scheduled tasks', text: 'A library script run again on a cron schedule, with catch-up for offline devices.', href: '/en/features/scheduled-tasks/' },
          { icon: 'i-policy', title: 'AI agents', text: 'Connect an AI assistant with read access; it proposes, a person approves in the console.', href: '/en/features/ai-agents/' }
        ], L)
      },
      {
        kick: 'Deploy and patch',
        title: 'How do you install software and updates?',
        alt: true,
        body: cards([
          { icon: 'i-rocket-launch', title: 'Software deployment', text: 'MSI, silent EXE, winget, .deb and .rpm, tracked device by device.', href: '/en/features/software-deployment/' },
          { icon: 'i-system-update-alt', title: 'Windows updates', text: 'The pending updates of each computer, installed now or at the time you choose.', href: '/en/features/windows-updates/' },
          { icon: 'i-policy', title: 'Maintenance windows', text: 'The time slots in which deployments and tasks are allowed to start.', href: '/en/features/maintenance-windows/' }
        ], L)
      },
      {
        kick: 'Keep a trail',
        title: 'How do you know what happened?',
        body: cards([
          { icon: 'i-receipt-long', title: 'Windows event logs', text: 'The Event Viewer of your computers, read from the console without opening a session.', href: '/en/features/windows-event-logs/' },
          { icon: 'i-history', title: 'Audit log', text: 'Who did what, on which device, and when: successes, failures and refusals.', href: '/en/features/audit-log/' }
        ], L, { two: true })
      },
      {
        kick: 'By system',
        title: 'Which features on which system?',
        alt: true,
        body: table(['Feature', 'Windows', 'Linux', 'macOS', 'Android'], [
          [a('/en/features/remote-desktop/', 'Remote desktop'), YES, 'Yes (X11, or Wayland on GNOME or KDE Plasma)', YES, 'Yes, with the user’s consent at each session'],
          [a('/en/features/remote-terminal/', 'Remote terminal'), 'Yes (PowerShell, cmd)', 'Yes (sh, Bash)', 'Yes (sh, Bash)', NO],
          [a('/en/features/file-transfer/', 'File transfer'), YES, YES, YES, NO],
          [a('/en/features/scripts/', 'Scripts and scheduled tasks'), 'Yes (PowerShell, cmd)', 'Yes (sh, Bash)', 'Yes (sh, Bash)', NO],
          [a('/en/features/software-deployment/', 'Software deployment'), 'Yes (MSI, EXE, winget)', 'Yes (.deb, .rpm)', NO, NO],
          [a('/en/features/windows-updates/', 'Updates'), YES, NO, NO, NO],
          [a('/en/features/windows-event-logs/', 'Event logs'), YES, NO, NO, NO]
        ], 'PALMI features by operating system') + prose(`<p>Agent systems and versions: see ${a('/en/features/agent/', 'the PALMI agent')}.</p>`)
      }
    ]
  },

  inventaire: {
    path: '/en/features/inventory/',
    crumb: 'Fleet inventory',
    title: 'List installed software on remote computers · PALMI',
    description: 'How to list installed software on remote computers: the PALMI inventory, its limits on each operating system, and the Microsoft methods.',
    kick: 'Know your fleet',
    h1: 'Fleet inventory: each device, its hardware, its software.',
    lede: 'To list installed software on remote computers, install the PALMI agent on each of them. The console shows the list of each device and finds those that have a given program. Software lists cover Windows, macOS and Linux, not Android.',
    resume: 'Hardware, system and software of each device, search by version.',
    body: [
      {
        title: 'How do you list installed software on remote computers?',
        body: points([
          { icon: 'i-computer', title: '1. Install the agent', text: 'The agent is installed on each computer. It sends its inventory to the server when it connects.' },
          { icon: 'i-receipt-long', title: '2. Read the list of one device', text: 'The device page has a software tab. A filter searches the name, publisher and version.' },
          { icon: 'i-inventory-2', title: '3. Search the whole fleet', text: '“Which devices have this program?”: enter part of its name, in any letter case. The program page lists its versions and the devices concerned.' }
        ]) + prose('<p>Every role of the organization can read these lists, read-only included. Each organization sees only its own devices.</p>')
      },
      {
        title: 'What does the list contain on each system?',
        body: table(['System', 'Software listed', 'What is missing'], [
          ['Windows', 'Programs installed for the whole machine, 64-bit and 32-bit: name, version, publisher and date, when Windows provides them', 'Per-user installations and Microsoft Store apps may be missing. Updates are not listed'],
          ['macOS', 'Apps in the Applications folder and packages installed by the installer (their identifier is used as the name)', 'Apps in personal folders and those shipped with macOS'],
          ['Linux', 'dpkg packages (Debian, Ubuntu) or rpm packages (Rocky Linux, AlmaLinux, Fedora)', 'Anything installed without dpkg or rpm'],
          ['Android', 'No software list', 'The device page keeps the hardware and phone status']
        ], 'Software inventoried on each system')
      },
      {
        title: 'What does a device record contain?',
        body: table(['Section', 'Information reported by the agent'], [
          ['System', 'Host name, system (name, version, build, architecture). On computers: boot time and signed-in users; domain on Windows and Linux, when there is one'],
          ['Hardware', 'Manufacturer, model, processor, cores, memory; serial number on computers'],
          ['Disks', 'Mount point, total and free space'],
          ['Network', 'On computers: interfaces, MAC addresses and IP addresses'],
          ['Phones and tablets', 'Battery, security patch level, network in use']
        ], 'Inventory content of a device') + prose('<p>Information that the system does not give stays empty.</p>')
      },
      {
        title: 'How current is the list?',
        alt: true,
        body: points([
          { icon: 'i-sync', title: 'When the agent connects', text: 'The agent sends its inventory each time it connects to the server, for example after the computer restarts.' },
          { icon: 'i-rocket-launch', title: 'After a deployment', text: 'After PALMI installs a package successfully, the server asks for the inventory again.' },
          { icon: 'i-history', title: 'Date shown', text: 'The device page gives the date of the inventory. A program added by hand afterwards may wait for the next connection. An offline device keeps its last list.' }
        ])
      },
      {
        title: 'How is the fleet organized?',
        body: points([
          { icon: 'i-apartment', title: 'One organization per customer', text: 'Each organization sees only its own devices. See the MSP page.' },
          { icon: 'i-dns', title: 'Device groups', text: 'Devices are sorted into groups; a group is a target for deployments, scripts and scheduled tasks, and sets consent to remote control.' },
          { icon: 'i-history', title: 'A removed device keeps its history', text: 'Removal is soft: host name and history stay available.' },
          { icon: 'i-vpn-key', title: 'Who sees, who manages', text: 'Every role sees devices; only owners and administrators manage devices and groups.' }
        ])
      },
      {
        title: 'What are the limits?',
        body: points([
          { icon: 'i-download', title: 'Bounded export', text: 'The software of the fleet can be exported as CSV, one row per program, version and device, 50,000 rows at most. Beyond that, narrow the name or open one program.' },
          { icon: 'i-inventory-2', title: 'As of the last inventory', text: 'The fleet list counts active devices only. Those without an inventory for more than 3 days are flagged: what is installed there today is unknown.' },
          { icon: 'i-history', title: 'No history, no alert', text: 'Each inventory replaces the previous one. PALMI does not flag a program added or removed.' },
          { icon: 'i-policy', title: 'No licence management', text: 'PALMI does not count licences and does not uninstall software.' },
          { icon: 'i-computer', title: '5,000 programs at most', text: 'Above that, on one device, only the first 5,000 programs by name are kept.' }
        ])
      },
      {
        title: 'What about the Microsoft tools?',
        body: prose(`<p>For Windows computers, the Microsoft tools may be enough.</p>
<ul>
<li><strong>PowerShell</strong>: ${a('https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/invoke-command', '<code>Invoke-Command</code> runs a command on several computers')}. It can ${a('https://learn.microsoft.com/en-us/powershell/scripting/samples/working-with-software-installations', 'read the <code>Uninstall</code> registry key')} there, which feeds the list of installed programs. Microsoft notes that no method is guaranteed to find every application. You need to ${a('https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_remote_requirements', 'enable remoting and have the rights')} on each computer.</li>
<li>Avoid the <code>Win32_Product</code> class: Microsoft says it ${a('https://learn.microsoft.com/en-us/powershell/scripting/samples/working-with-software-installations', 'can be slow and has side effects')}.</li>
<li><strong>winget</strong>: ${a('https://learn.microsoft.com/en-us/windows/package-manager/winget/list', '<code>winget list</code>')} shows the apps of the computer where the command runs. It has no option to target another one, and ${a('https://learn.microsoft.com/en-us/windows/package-manager/winget/troubleshooting', 'the winget command line is not supported in the system context')}.</li>
<li><strong>Intune</strong>: the ${a('https://learn.microsoft.com/en-us/intune/app-management/discovered-apps', 'discovered apps')} report lists the software of enrolled devices, and can take seven days to refresh. On a personal device, unmanaged apps are not collected. An ${a('https://learn.microsoft.com/en-us/intune/fundamentals/licensing', 'Intune licence')} is required.</li>
</ul>
<p>For a one-off check on a few computers of a network you already manage, PowerShell is enough. If your devices are already in Intune, start with its report. PALMI lets you read these lists in the console where you also manage your computers, Windows, macOS and Linux.</p>`)
      }
    ],
    faq: [{
      titre: 'Frequently asked questions',
      questions: [
        { q: 'Do you need to open a port on the computers?', a: '<p>Not for the inventory. The agent opens the connection to the server.</p>' },
        { q: 'Can you find the computers that have an old version?', a: '<p>Yes, one version at a time: open the program, then pick a version in the list. PALMI does not compare numbers and does not say which one is old.</p>' },
        { q: 'What if the computer is off?', a: '<p>Its last known list stays on screen, with its date.</p>' }
      ]
    }]
  },

  agent: {
    path: '/en/features/agent/',
    crumb: 'Agent and enrollment',
    title: 'The PALMI agent: installation, enrollment and updates',
    description: 'The PALMI agent for Windows, Linux, macOS and Android: supported systems, token enrollment, outbound connection, staged updates with automatic rollback.',
    kick: 'Agent',
    h1: 'The PALMI agent: install it once, it joins the console on its own.',
    lede: 'The agent is a service installed on each device you manage, written in Rust and published under AGPL-3.0 like the rest of PALMI. It opens an outbound connection to your server by itself and opens no listening port on the device. One enrollment token is enough for it to show up in the console.',
    resume: 'Supported systems, token enrollment, staged updates.',
    body: [
      { title: 'Which systems does the agent run on?', body: SYSTEMS + prose('<p>On another system or version, the agent may start, but nothing there is tested or guaranteed. iOS and iPadOS are not supported.</p>') },
      {
        title: 'How do you enroll a device?',
        alt: true,
        body: points([
          { icon: 'i-vpn-key', title: '1. Create an enrollment token', text: 'Label, target group, validity from 1 hour to 30 days, number of uses. The token is shown only once: the server keeps only its hash.' },
          { icon: 'i-download', title: '2. Run the install command', text: 'The console provides the agent and the command for the chosen system, with the server address and its certificate fingerprint.' },
          { icon: 'i-terminal', title: '3. Type the token', text: 'The token is never passed as an argument: it is typed and sent through standard input, so it stays out of the shell history and the process list.' },
          { icon: 'i-computer', title: '4. The device shows up in the console', text: 'In the group chosen when the token was created. On Android, a QR code links the phone.' }
        ])
      },
      {
        title: 'How does the agent run on the device?',
        body: table(['System', 'How it runs'], [
          ['Windows', 'Windows service with automatic start, SYSTEM account'],
          ['Linux', 'systemd service, root account'],
          ['macOS', 'launchd service, root account; remote control needs the Screen Recording and Accessibility permissions'],
          ['Android', 'App (outside the Play Store, installed from an APK file), without terminal, files or scripts']
        ], 'How the agent runs on each system')
      },
      {
        title: 'How does the agent update itself?',
        alt: true,
        body: points([
          { icon: 'i-sync', title: 'Campaigns, in batches', text: 'The instance administrator publishes a version; a campaign offers it to devices in batches.' },
          { icon: 'i-check-circle', title: 'Automatic rollback', text: 'The agent checks the file it receives, tries the new version and goes back to the previous one on its own if it cannot connect to the server.' },
          { icon: 'i-dns', title: 'Server first', text: 'The server is updated before the agents: it refuses an agent newer than itself.' },
          { icon: 'i-download', title: 'Uninstall', text: 'Uninstalling keeps the device identity, so a reinstall needs no new token; an option wipes everything.' }
        ])
      }
    ]
  },

  'bureau-a-distance': {
    path: '/en/features/remote-desktop/',
    crumb: 'Remote desktop',
    title: 'Browser-based remote desktop · PALMI',
    description: 'Remote control of Windows, Linux, macOS and Android devices from the browser, with no inbound port at the customer site and consent set per group.',
    kick: 'Take action',
    h1: 'Remote desktop: take control from the browser.',
    lede: 'With PALMI, a technician takes control of the screen of a Windows, Linux, macOS or Android device from the browser, with nothing to install on their side and no port to open at the customer site. User consent is set per device group, and each session is recorded in the audit log.',
    resume: 'Take control of the screen from the browser, consent per group.',
    body: [
      {
        title: 'Is the user told?',
        body: table(['Group setting', 'What happens'], [
          ['Ask', 'The device user must accept each remote control session; refusal or no answer means no session.'],
          ['Notify', 'The user is told, without having to accept.'],
          ['None', 'No request and no notice: meant for servers and computers without a user.'],
          ['Android', 'The user always accepts screen sharing, at each session.']
        ], 'Consent to remote control') + prose('<p>On Windows, in Ask or Notify mode: if a user signs in during a session started on the sign-in screen, image and input are paused and that mode’s consent applies to them; a refusal or no answer closes the session.</p>')
      },
      {
        title: 'What can you do in a session?',
        alt: true,
        body: points([
          { icon: 'i-screen-share', title: 'One screen or all screens', text: 'Choice of displayed screen, Economy, Balanced or High quality; H.264 video, with an image fallback.' },
          { icon: 'i-policy', title: 'Windows secure desktop', text: 'User Account Control and the lock screen stay visible; Ctrl+Alt+Del is sent on Windows.' },
          { icon: 'i-receipt-long', title: 'Clipboard', text: 'Text copy and paste between the browser and the device, up to 128 KiB.' },
          { icon: 'i-apartment', title: 'Shared session', text: 'Several technicians can follow the same session.' }
        ])
      },
      {
        title: 'On which systems?',
        body: table(['System', 'Remote control'], [
          ['Windows', 'Yes'],
          ['Linux', 'X11 session, or Wayland on GNOME or KDE Plasma; other Wayland desktops are not supported'],
          ['macOS', 'Signed-in session, with the Screen Recording and Accessibility permissions granted to the agent'],
          ['Android', 'Attended support, with the user’s consent at each session']
        ], 'Remote desktop by system')
      },
      {
        title: 'Who can take control, and how is it tracked?',
        alt: true,
        body: points([
          { icon: 'i-vpn-key', title: 'Allowed roles', text: 'Owner, administrator and technician; the read-only role cannot take control.' },
          { icon: 'i-history', title: 'Audit log', text: 'Opening, connected technicians and duration of each session are recorded.' },
          { icon: 'i-policy', title: 'Can be turned off', text: 'An owner or administrator can turn remote control off for the whole organization; open sessions close at once.' }
        ])
      }
    ]
  },

  'terminal-a-distance': {
    path: '/en/features/remote-terminal/',
    crumb: 'Remote terminal',
    title: 'Remote PowerShell, cmd and Bash terminal · PALMI',
    description: 'Remote PowerShell, cmd, sh or Bash terminal on Windows, Linux and macOS, as SYSTEM or as the user, with sessions recorded and replayable.',
    kick: 'Take action',
    h1: 'Remote terminal: PowerShell or shell, without taking control.',
    lede: 'PALMI opens a PowerShell, cmd, sh or Bash terminal on a Windows, Linux or macOS device, right in the console. The execution account is chosen every time, SYSTEM or the signed-in user, and the session content is recorded for replay.',
    resume: 'PowerShell, cmd, sh or Bash in the console, session recorded.',
    body: [
      {
        title: 'With which rights does the terminal open?',
        body: table(['Context', 'Effect'], [
          ['SYSTEM', 'The device’s system account (root on Linux and macOS): full rights.'],
          ['Signed-in user', 'The terminal opens as the person signed in to the device.']
        ], 'Terminal execution contexts') + prose('<p>The context is chosen explicitly, with no default. Shells offered: PowerShell and cmd on Windows, sh and Bash on Linux and macOS. The terminal is not offered on Android.</p>')
      },
      {
        title: 'What is kept from a terminal session?',
        alt: true,
        body: points([
          { icon: 'i-history', title: 'Output and keystrokes recorded', text: 'What is displayed, each key typed and by whom, resizes and process end; a “Session recorded” banner shows it.' },
          { icon: 'i-policy', title: 'Passwords included', text: 'Keystrokes are recorded as typed, even when the terminal hides them: the console says so.' },
          { icon: 'i-vpn-key', title: 'Restricted replay', text: 'Owners and administrators replay sessions (1× to 8× speed, keystroke view); each replay is itself recorded.' },
          { icon: 'i-sync', title: 'On by default, can be turned off', text: 'Kept as long as the audit log (365 days by default, set by the operator).' }
        ])
      },
      {
        title: 'When does a session close?',
        body: points([
          { icon: 'i-check-circle', title: 'Maximum duration and inactivity', text: 'A session closes at its maximum duration, or after a long time without input.' },
          { icon: 'i-vpn-key', title: 'Changed rights', text: 'It also closes, at the latest when its authorization is renewed (a few minutes), if the technician’s rights change: role, organization, or an address no longer on the IP list.' },
          { icon: 'i-apartment', title: 'Together', text: 'A second technician can be invited into the same session; their keystrokes carry their name.' }
        ])
      }
    ]
  },

  'transfert-de-fichiers': {
    path: '/en/features/file-transfer/',
    crumb: 'File transfer',
    title: 'Remote file transfer · PALMI',
    description: 'Browse a device’s folders, upload and download files up to 8 GiB with an end-to-end SHA-256 check, on Windows, Linux and macOS.',
    kick: 'Take action',
    h1: 'File transfer: upload and download without leaving the device page.',
    lede: 'From the page of a Windows, Linux or macOS device, PALMI browses its folders, uploads and downloads files. Each transfer is checked end to end with a SHA-256 hash.',
    resume: 'Browse, upload and download files, hash checked.',
    body: [
      {
        title: 'What can you do in the file browser?',
        body: points([
          { icon: 'i-folder-open', title: 'Browse and search', text: 'Navigate the device’s folders, search, create a folder.' },
          { icon: 'i-download', title: 'Upload and download', text: 'Put a file on the device, get a file from the device, delete.' },
          { icon: 'i-vpn-key', title: 'Service account', text: 'Files are accessed with the agent’s account: SYSTEM on Windows, root on Linux and macOS.' }
        ])
      },
      {
        title: 'What are the limits?',
        alt: true,
        body: table(['Item', 'Value'], [
          ['Maximum transfer size', '8 GiB'],
          ['Integrity check', 'SHA-256 hash checked end to end'],
          ['Entries listed per folder', '5,000 at most'],
          ['Systems', 'Windows, Linux, macOS (not Android)'],
          ['Allowed roles', 'Owner, administrator, technician']
        ], 'File transfer limits')
      }
    ]
  },

  scripts: {
    path: '/en/features/scripts/',
    crumb: 'Scripts',
    title: 'PowerShell and shell scripts across your fleet · PALMI',
    description: 'A per-organization library of PowerShell, cmd, sh and Bash scripts, run on a selection or a group, with output, exit code and duration per device.',
    kick: 'Automate',
    h1: 'Scripts: one command, a whole group, one result per device.',
    lede: 'PALMI runs a PowerShell, cmd, sh or Bash script on a device, a selection or a group, and shows the output, exit code and duration of each device. Scripts are kept in a library that belongs to each organization.',
    resume: 'Script library, output and exit code per device.',
    body: [
      {
        title: 'How does a run work?',
        body: points([
          { icon: 'i-receipt-long', title: 'Organization library', text: 'Scripts are saved once and reused; PowerShell, cmd, sh and Bash.' },
          { icon: 'i-policy', title: 'Confirm before acting', text: 'The execution account (SYSTEM or signed-in user) is required and shown with the number of target devices before launch.' },
          { icon: 'i-vpn-key', title: 'Parameters and secret parameters', text: 'Script parameters are passed as environment variables; a parameter can be declared secret.' },
          { icon: 'i-check-circle', title: 'Result per device', text: 'Output, exit code and duration; “timed out” and “offline” states when a device does not answer.' }
        ])
      },
      {
        title: 'Does the agent embed a script engine?',
        alt: true,
        body: prose('<p>No. The agent starts the system’s own interpreter (PowerShell, cmd, sh, Bash): PALMI adds no scripting language to the agent. Scripts are not offered on Android.</p><p>To run a script on a schedule, see <a href="/en/features/scheduled-tasks/">scheduled tasks</a>; for an interactive session, the <a href="/en/features/remote-terminal/">remote terminal</a>.</p>')
      }
    ]
  },

  'taches-planifiees': {
    path: '/en/features/scheduled-tasks/',
    crumb: 'Scheduled tasks',
    title: 'Scheduled tasks: recurring scripts across your fleet · PALMI',
    description: 'Run a library script again on a cron schedule and time zone, on a selection or a group, with catch-up for offline devices.',
    kick: 'Automate',
    h1: 'Scheduled tasks: the same script, at regular intervals.',
    lede: 'A PALMI scheduled task runs a library script again on a cron schedule, in the chosen time zone, on a selection of devices or a group. A device that is offline at run time gets the script when it comes back, within the chosen catch-up delay.',
    resume: 'Scripts run on a cron schedule, catch-up for offline devices.',
    body: [
      {
        title: 'How is a scheduled task defined?',
        body: table(['Setting', 'Detail'], [
          ['Script', 'A script from the organization’s library'],
          ['Target devices', 'A selection of devices, or a group evaluated at each run: a device added to the group is served at the next run'],
          ['Schedule', 'Cron expression (minute, hour, day, month, day of week), at most one run every 5 minutes'],
          ['Time zone', 'Hours of the task’s time zone, daylight saving changes included'],
          ['Catch-up', 'A device that is off or asleep at run time gets the script if it comes back within this delay'],
          ['Maintenance window', 'Optional: runs respect the allowed time slots']
        ], 'Settings of a scheduled task')
      },
      {
        title: 'What can you do with an existing task?',
        body: points([
          { icon: 'i-rocket-launch', title: 'Run now', text: 'After confirmation, a run starts right away, without moving the next one. Outside the task’s maintenance window, it is refused.' },
          { icon: 'i-sync', title: 'Pause and resume', text: 'A paused task has no scheduled runs until you resume it. Pending sends are cancelled; a script already sent is not stopped.' },
          { icon: 'i-inventory-2', title: 'Duplicate', text: 'The form opens already filled in. The copy is paused: create it, then resume it when it should run.' }
        ])
      },
      {
        title: 'What becomes of each run?',
        alt: true,
        body: prose('<p>Each run is an ordinary execution: output, exit code and duration per device, and a trace in the <a href="/en/features/audit-log/">audit log</a>.</p>')
      }
    ]
  },

  'deploiement-logiciels': {
    path: '/en/features/software-deployment/',
    crumb: 'Software deployment',
    title: 'Remote software deployment: MSI, EXE, winget · PALMI',
    description: 'Remote software deployment with PALMI: MSI, EXE, winget, .deb and .rpm packages, status per device, the limits of cancelling, and Microsoft tools.',
    kick: 'Deploy',
    h1: 'Software deployment: publish a package, track every device.',
    lede: 'To deploy software remotely with PALMI, create a package, choose devices or a group, then follow the result device by device. The feature installs on Windows and Linux. It does not cover macOS or Android.',
    resume: 'MSI, EXE, winget, .deb and .rpm, tracked device by device.',
    body: [
      {
        title: 'How do you deploy software remotely?',
        body: points([
          { icon: 'i-inventory-2', title: '1. Create the package', text: 'Name, installation type, version. You upload the file to the server, or give the winget identifier.' },
          { icon: 'i-computer', title: '2. Choose the devices', text: 'Devices one by one, 1,000 at most, or a group. The group list is fixed when the deployment is created.' },
          { icon: 'i-policy', title: '3. Choose the time', text: 'Now or on a date, within a maintenance window if you want.' },
          { icon: 'i-rocket-launch', title: '4. Set the pace', text: '10 installations at once and one attempt per device, by default. Up to 10 attempts.' }
        ])
      },
      {
        title: 'Which package types?',
        body: table(['Type', 'System', 'Installation'], [
          ['MSI', 'Windows', '.msi file uploaded to the server, installed without UI (msiexec /qn /norestart)'],
          ['Silent EXE', 'Windows', '.exe file uploaded to the server, run with the arguments you give'],
          ['winget', 'Windows', 'Downloaded by the device from a winget source, by exact identifier, installed for the whole machine'],
          ['.deb', 'Debian, Ubuntu', 'File uploaded to the server, installed by apt-get non-interactively'],
          ['.rpm', 'Rocky Linux, AlmaLinux, Fedora', 'File uploaded to the server, installed by dnf non-interactively']
        ], 'Supported package types') + prose(`<ul>
<li>The agent installs with system rights. An EXE installer must therefore run without any window.</li>
<li>Before running a file, the agent checks its size and hash.</li>
<li>winget comes with App Installer. It may be missing on Windows Server before 2025, on LTSC editions or on a computer where it was removed. Without it, the deployment fails.</li>
<li>PALMI runs the winget command with system rights. ${a('https://learn.microsoft.com/en-us/windows/package-manager/winget/troubleshooting', 'Microsoft does not support this use')}. Try it on one device before a wide deployment.</li>
<li>Default success codes: 0, and 3010 (restart required).</li>
<li>By default, a file is 4 GiB at most and the repository of an organization 50 GiB. The server operator can change these limits.</li>
<li>macOS packages are not offered by the console.</li>
</ul>`)
      },
      {
        title: 'How do you track a deployment?',
        alt: true,
        body: points([
          { icon: 'i-check-circle', title: 'Device by device', text: 'Pending, running, succeeded, succeeded with restart required, failed, offline, cancelled or not applicable.' },
          { icon: 'i-receipt-long', title: 'Why it failed', text: 'The console shows the exit code and the end of the installer log.' },
          { icon: 'i-computer', title: 'Device turned off', text: 'It is waited for until the deadline, 7 days after the start from the console. It is then marked offline.' },
          { icon: 'i-sync', title: 'Retry failures', text: 'Failed or offline devices are run again without redoing the successes.' }
        ])
      },
      {
        title: 'Can you cancel a deployment?',
        body: table(['State of the device', 'Effect of cancelling'], [
          ['Pending', 'It will receive nothing'],
          ['Windows, download in progress', 'Nothing is run'],
          ['Windows, EXE running', 'The installer and the programs it started are stopped. A part handed to a Windows service may still finish'],
          ['Windows, MSI or winget running', 'The installer is stopped, but a Windows service may still finish or undo the operation'],
          ['Linux, before apt-get or dnf starts', 'Nothing is run'],
          ['Linux, apt-get or dnf started', 'The installation runs to the end'],
          ['Agent too old', 'The running installation continues']
        ], 'Actual effect of cancelling') + prose('<p>Cancelling uninstalls nothing. A cancelled deployment cannot be run again: create a new one.</p>')
      },
      {
        title: 'Who can do what?',
        body: table(['Action', 'Who can do it'], [
          ['See packages and deployments', 'Owner, administrator, technician and read-only'],
          ['Create a package, deploy, retry, cancel', 'Owner, administrator and technician']
        ], 'Rights on deployment') + prose(`<p>The ${a('/en/features/audit-log/', 'audit log')} keeps deployment creations, retries and cancellations. An organization can turn packages and updates off; cancelling stays possible.</p>`)
      },
      {
        title: 'What are the limits?',
        body: points([
          { icon: 'i-history', title: 'No uninstall, no rollback', text: 'PALMI installs. It has no action to uninstall or go back to the previous version.' },
          { icon: 'i-system-update-alt', title: 'No automatic updating', text: 'A deployment does not repeat and does not follow new versions.' },
          { icon: 'i-apartment', title: 'Fixed group', text: 'A device added to the group after creation does not get the package.' },
          { icon: 'i-policy', title: 'Restart', text: 'PALMI does not restart a device on its own. An EXE installer or a package script may do it.' }
        ])
      },
      {
        title: 'What about the Microsoft tools?',
        body: prose(`<ul>
<li><strong>Group Policy</strong>, in an Active Directory domain: it ${a('https://learn.microsoft.com/en-us/troubleshoot/windows-server/group-policy/use-group-policy-to-install-software', 'installs an MSI package when the computer starts')}, from a shared folder. For MSI files on domain computers, it is often enough.</li>
<li><strong>PowerShell</strong>: you can ${a('https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.management/copy-item', 'copy the file to the remote computer')}, then ${a('https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.management/start-process', 'run the installer and wait for it')} (<code>-Wait</code>). By default, the remote computer ${a('https://learn.microsoft.com/en-us/powershell/scripting/security/remoting/ps-remoting-second-hop', 'does not pass your credentials on to a third share')}. Tracking and retries are up to you.</li>
<li><strong>winget</strong>: it ${a('https://learn.microsoft.com/en-us/windows/package-manager/winget/', 'installs software on the computer where it runs')}. Microsoft says its command line ${a('https://learn.microsoft.com/en-us/windows/package-manager/winget/troubleshooting', 'is not supported in the system context')}.</li>
<li><strong>Intune</strong>: it deploys ${a('https://learn.microsoft.com/en-us/intune/app-management/deployment/', 'Win32, MSI or Microsoft Store apps')}, ${a('https://learn.microsoft.com/en-us/intune/app-management/monitor-assignments', 'tracks the status of each device')} and can ${a('https://learn.microsoft.com/en-us/intune/app-management/deployment/assign-groups', 'uninstall an app it installed')}. Devices must be enrolled in it, with the ${a('https://learn.microsoft.com/en-us/intune/fundamentals/licensing', 'required licences')}. If that is already your case, it is often enough, and it uninstalls, which PALMI does not.</li>
</ul>
<p>PALMI lets you deploy and follow installations from the console where you already manage your computers, Windows and Linux.</p>`)
      }
    ],
    faq: [{
      titre: 'Frequently asked questions',
      questions: [
        { q: 'Can software be installed without the user seeing it?', a: '<p>Packages are installed without interaction: msiexec without UI, silent winget, apt-get and dnf without questions. For an EXE, your arguments are what make it silent.</p>' },
        { q: 'Do you need a network share?', a: '<p>No. The agent downloads the file from the PALMI server. A winget package comes from its winget source.</p>' },
        { q: 'What if the computer is off?', a: '<p>The deployment waits for it until its deadline. Then the device is marked offline and can be run again.</p>' }
      ]
    }]
  },

  'correctifs-windows': {
    path: '/en/features/windows-updates/',
    crumb: 'Windows updates',
    title: 'Remote Windows patch management · PALMI',
    description: 'Windows patch management with PALMI: see the pending updates of each computer and install them remotely, with no forced restart.',
    kick: 'Patch',
    h1: 'Windows updates: see what is missing, install when you choose.',
    lede: 'Windows patch management in PALMI lists the pending updates of each computer and installs them when you ask. It covers Windows only, and PALMI does not restart a computer on its own.',
    resume: 'Pending updates per computer, installed now or scheduled.',
    body: [
      {
        title: 'How are pending updates collected?',
        body: points([
          { icon: 'i-sync', title: 'Every day', text: 'PALMI queries the computers it can reach about every 24 hours. A computer that is off is queried when it comes back.' },
          { icon: 'i-computer', title: 'On demand', text: 'The “Refresh” button runs the search again on an online computer. It can take up to 5 minutes.' },
          { icon: 'i-system-update-alt', title: 'Windows Update or WSUS', text: 'The agent queries the source configured on the computer. PALMI does not change it.' },
          { icon: 'i-policy', title: 'Failures shown', text: 'The device page shows the date and reason of a failed search, with the Windows code if there is one.' },
          { icon: 'i-inventory-2', title: 'Details of each update', text: 'Title, KB number, classification, severity and size, when Windows provides them.' },
          { icon: 'i-check-circle', title: 'Flags', text: 'The list shows updates already downloaded and those that need a restart. Updates hidden on the computer are not listed.' }
        ])
      },
      {
        title: 'How do you install updates?',
        body: table(['From', 'What is installed', 'When'], [
          ['The page of one device', 'The updates you tick. “Select security” picks the security ones.', 'Now'],
          ['A new deployment, on devices or a group', 'All pending updates of each device, as of the last search', 'Now or on a chosen date, within a maintenance window if you want']
        ], 'Two ways to install updates') + prose(`<p>An offline device is waited for, 7 days by default. A ${a('/en/features/maintenance-windows/', 'maintenance window')} controls the start: an installation that has begun runs to the end. A device never searched ends in failure, with nothing installed.</p>`)
      },
      {
        title: 'What do you see after installing?',
        body: points([
          { icon: 'i-check-circle', title: 'Result for each update', text: 'The log of each device gives the Windows identifier of the update, success or failure, and the error code.' },
          { icon: 'i-policy', title: 'Restart flagged', text: 'The agent never restarts the computer on its own. While a pending restart blocks Windows Update, nothing new is installed.' },
          { icon: 'i-sync', title: 'Retry', text: 'Failed or offline devices are run again without redoing the successes.' },
          { icon: 'i-history', title: 'Cancel', text: 'Waiting devices receive nothing. An update installation already under way runs to the end.' }
        ])
      },
      {
        title: 'Who can do what?',
        body: table(['Action', 'Who can do it'], [
          ['See the pending updates', 'Owner, administrator, technician and read-only'],
          ['Refresh, install, retry, cancel', 'Owner, administrator and technician'],
          ['Read the audit log', 'Owner and administrator']
        ], 'Rights on Windows updates') + prose(`<p>The ${a('/en/features/audit-log/', 'audit log')} keeps installation requests, retries, cancellations and successful searches. An organization can turn packages and updates off: there is then no search and no installation.</p>`)
      },
      {
        title: 'What are the limits?',
        body: points([
          { icon: 'i-vpn-key', title: 'Licences accepted for you', text: 'Some updates come with a licence agreement. The agent accepts it on behalf of the organization that starts the installation: starting it means accepting it.' },
          { icon: 'i-computer', title: 'Windows, computer online', text: 'The feature covers Windows only. Searching and installing need a computer that can be reached.' },
          { icon: 'i-policy', title: 'No automatic approval', text: 'No rule by classification or severity. Nothing is installed unless a person asked for it.' },
          { icon: 'i-system-update-alt', title: 'No pick for later', text: 'In the console, a scheduled deployment takes all pending updates. It does not repeat.' },
          { icon: 'i-inventory-2', title: 'No fleet-wide view', text: 'Updates are read one computer at a time. There is no list of what the fleet is missing and no compliance report.' },
          { icon: 'i-history', title: 'No rollback', text: 'PALMI does not uninstall an update and cannot hide one.' }
        ])
      },
      {
        title: 'What about the Microsoft tools?',
        body: prose(`<ul>
<li><strong>Windows Update</strong>, built into Windows: it ${a('https://learn.microsoft.com/en-us/windows/deployment/update/how-windows-update-works', 'searches, downloads and installs updates')} according to the computer’s settings, and ${a('https://learn.microsoft.com/en-us/windows/deployment/update/waas-restart', 'handles restarts')}. For one computer or a small fleet where automatic installation is fine, it is enough.</li>
<li><strong>WSUS</strong>, on a Windows server: the administrator ${a('https://learn.microsoft.com/en-us/windows-server/administration/windows-server-update-services/plan/plan-your-wsus-deployment', 'approves updates, puts computers in groups and reads reports')}. Microsoft writes: “${a('https://learn.microsoft.com/en-us/windows-server/administration/windows-server-update-services/get-started/windows-server-update-services-wsus', 'WSUS is deprecated and is no longer adding new features.')} However, it continues to be supported for production deployments, and receives security and quality updates as per the product lifecycle.”</li>
<li><strong>Intune</strong>: it ${a('https://learn.microsoft.com/en-us/intune/device-updates/windows/', 'manages Windows updates through policies')}, with deferrals, deadlines, approvals and reports. Devices must be enrolled in it, with the required licences. If that is already your case, it offers rules that PALMI does not have.</li>
</ul>
<p>PALMI lets you see and start updates from the console where you already manage your computers.</p>`)
      }
    ],
    faq: [{
      titre: 'Frequently asked questions',
      questions: [
        { q: 'Does PALMI restart computers?', a: '<p>Not on its own. The console says a restart is required. With the right to run scripts, you can request it from the page of an online device. The computer’s own Windows settings may still schedule one.</p>' },
        { q: 'Do you need a WSUS server?', a: '<p>No. The agent queries the source configured on the computer: Windows Update, or your WSUS server if the computer uses it.</p>' },
        { q: 'Are security updates installed by themselves?', a: '<p>Not by PALMI. It collects them every day, but a person starts the installation. Windows Update keeps its own settings.</p>' },
        { q: 'What if the computer is off?', a: '<p>The installation waits for it until it expires, 7 days after the start by default. Then the device is marked offline and can be run again.</p>' }
      ]
    }]
  },

  'fenetres-de-maintenance': {
    path: '/en/features/maintenance-windows/',
    crumb: 'Maintenance windows',
    title: 'Maintenance windows for deployments and tasks · PALMI',
    description: 'Set the time slots (days, time, duration, time zone) in which deployments, updates and scheduled tasks are allowed to start.',
    kick: 'Plan',
    h1: 'Maintenance windows: act when the customer planned for it.',
    lede: 'A PALMI maintenance window is a recurring time slot in which the deployments and scheduled tasks attached to it are allowed to start. It is set by days of the week, opening time, duration and time zone.',
    resume: 'Time slots in which deployments and tasks start.',
    body: [
      {
        title: 'How is a window defined?',
        body: table(['Setting', 'Detail'], [
          ['Days', 'One or more days of the week'],
          ['Opening time', 'The time at which the window opens'],
          ['Duration', 'From 1 to 1,440 minutes'],
          ['Time zone', 'Required: the window follows the customer’s local time']
        ], 'Settings of a maintenance window')
      },
      {
        title: 'What does it apply to?',
        alt: true,
        body: cards([
          { icon: 'i-rocket-launch', title: 'Software deployments', text: 'An attached deployment starts only within the window.', href: '/en/features/software-deployment/' },
          { icon: 'i-system-update-alt', title: 'Windows updates', text: 'Scheduled update installation follows the same rule.', href: '/en/features/windows-updates/' },
          { icon: 'i-sync', title: 'Scheduled tasks', text: 'The runs of a task respect the chosen window.', href: '/en/features/scheduled-tasks/' }
        ], L)
      }
    ]
  },

  'journaux-windows': {
    path: '/en/features/windows-event-logs/',
    crumb: 'Windows event logs',
    title: 'Remote Event Viewer for Windows event logs · PALMI',
    description: 'A Remote Event Viewer in your browser: read a computer’s Windows event logs from PALMI, with filters and export. The built-in Windows tools are covered too.',
    kick: 'Keep a trail',
    h1: 'Windows event logs: the Event Viewer, without taking control.',
    lede: 'PALMI reads a computer’s Windows event logs from the console, without opening an interactive session. It is a Remote Event Viewer in your browser. The computer must be running Windows and be online.',
    resume: 'The Event Viewer of your computers, read from the console.',
    body: [
      {
        title: 'Which logs can you read?',
        body: table(['Log', 'Who can read it'], [
          ['Application, System, Setup', 'Owner, administrator, technician and read-only'],
          ['Another channel, typed by name (for example Microsoft-Windows-PowerShell/Operational)', 'Owner, administrator, technician and read-only'],
          ['Security and ForwardedEvents (forwarded events)', 'Owner and administrator only']
        ], 'Windows logs readable from the console') + prose('<p>An organization can also turn event log reading off for all its members.</p>')
      },
      {
        title: 'How do you find an event?',
        body: table(['Filter', 'What you choose'], [
          ['Level', 'Critical, Error, Warning, Information or Verbose; one or several'],
          ['Source', 'The program that wrote the event, for example Service Control Manager'],
          ['Event ID', 'The number of the event, for example 7036'],
          ['Dates', 'From a date, to a date'],
          ['Shortcut', 'Errors and critical events of the last 24 hours']
        ], 'Event log filters') + prose('<p>One search takes up to 20 sources and event IDs in total. Events are listed from newest to oldest, up to 50 per page. You then move on to older ones. Click an event to see its message and its original XML.</p>')
      },
      {
        title: 'How are the logs read?',
        body: points([
          { icon: 'i-sync', title: 'On demand', text: 'The agent installed on the computer reads the events when you look at them. The server does not store them.' },
          { icon: 'i-computer', title: 'Through the agent', text: 'The agent opens the connection to the server itself. You do not type a Windows password.' },
          { icon: 'i-download', title: 'CSV or JSON export', text: 'The export uses your filters, beyond the page on screen, up to 10,000 events. An export that is too large or too long is refused: narrow the filters.' }
        ])
      },
      {
        title: 'What does the audit log keep?',
        body: table(['Action', 'Written to the audit log'], [
          ['Reading Security or ForwardedEvents', 'Yes: successful, failed or refused reads'],
          ['Exporting a log', 'Yes: successful or failed exports'],
          ['Reading any other log on screen', 'No']
        ], 'What is recorded about event logs') + prose(`<p>The ${a('/en/features/audit-log/', 'audit log')} is reserved for the organization’s owner and administrators.</p>`)
      },
      {
        title: 'What are the limits?',
        body: points([
          { icon: 'i-sync', title: 'Online computers', text: 'If the computer is off or disconnected, its logs cannot be read.' },
          { icon: 'i-computer', title: 'Windows only', text: 'The feature does not exist for Linux, macOS or Android.' },
          { icon: 'i-policy', title: 'No collection, no alerts', text: 'PALMI does not gather the logs of your computers and does not warn you when an event occurs.' }
        ])
      },
      {
        title: 'What about the Windows tools?',
        body: prose(`<p>Windows can read the logs of another computer, at no extra cost. On a local network or a domain, this works very well.</p>
<ul>
<li><strong>Event Viewer</strong>: the ${a('https://learn.microsoft.com/en-us/host-integration-server/core/how-to-select-computers-in-event-viewer1', '“Connect to another computer”')} command.</li>
<li><strong>wevtutil</strong>, on the command line: ${a('https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/wevtutil', 'the <code>/r</code> option')} names the remote computer.</li>
<li><strong>PowerShell</strong>: ${a('https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.diagnostics/get-winevent', '<code>Get-WinEvent -ComputerName</code>')}, one computer at a time.</li>
</ul>
<p>What you need:</p>
<ul>
<li>your computer must reach the other one over the network;</li>
<li>on the remote computer, the firewall must allow ${a('https://learn.microsoft.com/en-us/windows/win32/wes/accessing-remote-computers', '“Remote Event Log Management”')};</li>
<li>the account you use must have rights on that computer;</li>
<li>for the Security log, it needs ${a('https://learn.microsoft.com/en-us/windows/win32/eventlog/event-logging-security', 'the right to manage auditing and the security log')}.</li>
</ul>`)
      }
    ]
  },

  'journal-d-audit': {
    path: '/en/features/audit-log/',
    crumb: 'Audit log',
    title: 'Audit log: who did what, on which device · PALMI',
    description: 'Audit log per organization: actions on the fleet, accounts and access, with author, target, result and date. Filters and configurable retention.',
    kick: 'Keep a trail',
    h1: 'Audit log: who did what, on which device, and when.',
    lede: 'PALMI writes actions on the fleet, accounts and access to an audit log that belongs to the organization: author, target, result and date, failures as well as successes. A change to the fleet and its entry are committed together, and PALMI never changes an entry once written.',
    resume: 'Actions on the fleet, successes and failures, with author, target and date.',
    body: [
      {
        title: 'What makes this log reliable?',
        body: points([
          { icon: 'i-history', title: 'Committed with the change', text: 'A change to the fleet (script run, deployment, group, setting) and its audit entry are committed in the same transaction. The Security and ForwardedEvents logs, a log export or a recorded terminal session open only if their entry is written. Refusals and actions on accounts are recorded separately.' },
          { icon: 'i-policy', title: 'No rewriting', text: 'No PALMI feature changes an entry, and a database trigger refuses to modify one. Retention purging removes old entries.' },
          { icon: 'i-apartment', title: 'Two logs', text: 'One log per organization, and an instance log for the operator’s actions.' },
          { icon: 'i-check-circle', title: 'Successes and failures', text: 'A refused sign-in or a forbidden action is recorded just like a successful one.' }
        ]) + prose('<p><strong>Its limit:</strong> the log attributes users’ actions. It does not protect against an administrator of the server or of the database, who can alter it.</p>')
      },
      {
        title: 'How do you read it?',
        alt: true,
        body: table(['Item', 'Detail'], [
          ['Filters', 'Action family, actor, target, result, dates; a dedicated filter for AI agents'],
          ['Who reads it', 'Owner and administrator of the organization'],
          ['Linked sessions', 'Recorded terminal sessions can be replayed from the log'],
          ['Viewing', 'Simply viewing something is generally not recorded, for example reading on screen a Windows log other than Security or ForwardedEvents'],
          ['Retention', '365 days by default, set by the operator'],
          ['Export', 'As CSV from the console, with the filters on screen: every page, up to 50,000 entries']
        ], 'Reading the audit log')
      }
    ]
  },

  'agents-ia': {
    path: '/en/features/ai-agents/',
    crumb: 'AI agents',
    title: 'AI agents and MCP server, under human control · PALMI',
    description: 'Connect an MCP-compatible AI assistant to PALMI: read access to the fleet, scripts proposed then approved by a person in the console. Off by default.',
    kick: 'Automate',
    h1: 'AI agents: the assistant proposes, a person approves.',
    lede: 'PALMI provides an MCP server that lets an AI assistant read an organization’s fleet: devices, inventory, logs, runs, deployments, audit. An AI agent can propose a script, but nothing runs until a person approves it in the console. The feature is off by default.',
    resume: 'An AI assistant reads the fleet and proposes; a person approves.',
    body: [
      {
        title: 'How is access opened?',
        body: points([
          { icon: 'i-dns', title: 'Off by default, twice', text: 'The MCP server is off by default on the operator side, and AI access is off by default in each organization.' },
          { icon: 'i-vpn-key', title: 'OAuth sign-in with consent', text: 'The MCP client (for example Claude Code, claude.ai or ChatGPT) connects with OAuth 2.1 after a consent screen.' },
          { icon: 'i-apartment', title: 'Limited to the allowed organizations', text: 'The AI agent reaches, with your rights, the organizations you are a member of and where AI access is enabled; the consent screen lists them, and each request names one.' }
        ])
      },
      {
        title: 'What can an AI agent do?',
        alt: true,
        body: table(['Action', 'Control'], [
          ['Read the fleet', 'Devices, inventory, software, updates, logs, scripts, runs, deployments, windows, packages, audit'],
          ['Propose a script', 'Nothing runs without human approval in the console; a proposal expires after 15 minutes; approving needs a recent sign-in or a one-time code'],
          ['Visual troubleshooting', 'Session of 5 to 30 minutes, watched live, stopped at once; a person must accept it in the console before it starts; no Ctrl+Alt+Del or clipboard'],
          ['Traceability', 'AI agent actions can be filtered in the audit log']
        ], 'What an AI agent can do')
      },
      {
        title: 'Does it cost extra?',
        body: prose(`<p><strong>${MENTION_MCP.en.inclus}</strong> ${MENTION_MCP.en.fournisseur} <a href="/en/pricing/">See pricing</a>.</p>`)
      }
    ]
  },

  msp: {
    menu: 'MSPs',
    path: '/en/msp/',
    crumb: 'IT providers and MSPs',
    title: 'PALMI for IT providers and MSPs · Isolated organizations',
    description: 'With PALMI, an MSP manages all its customers’ fleets from one console: one isolated organization per customer, four roles, audit and settings per organization.',
    kick: 'IT providers and MSPs',
    h1: 'Many customers, one console.',
    lede: 'With PALMI, an IT provider or MSP manages all its customers’ fleets from one console: one isolated organization per customer, with its members, roles, settings and audit log. Isolation between organizations is checked by a test on every continuous integration run.',
    resume: 'One isolated organization per customer, roles and audit per organization.',
    ctas: [{ href: lienInstallation(L), text: 'Install PALMI', primary: true }, { href: '/en/security/', text: 'See security' }],
    body: [
      {
        title: 'How are customers kept apart?',
        body: points([
          { icon: 'i-apartment', title: 'One organization per customer', text: 'Devices, groups, scripts, packages, logs and audit belong to an organization; an organization never sees its neighbor.' },
          { icon: 'i-policy', title: 'Filtering in the data access layer', text: 'Each request carries an organization, and the filter applies next to the database, not only in the interface.' },
          { icon: 'i-check-circle', title: 'Tested on every integration', text: 'An isolation test creates two organizations and one resource of each type: any cross read or write must fail. A table missing from the test makes it fail.' }
        ])
      },
      {
        title: 'Who can do what in an organization?',
        alt: true,
        body: table(['Role', 'Rights'], [
          ['Owner', 'Everything, billing included'],
          ['Administrator', 'Everything except billing: members, audit, IP list, Security log, settings'],
          ['Technician', 'See the fleet, terminal, remote desktop, files, scripts, packages, updates, logs (except Security), enrollment tokens'],
          ['Read-only', 'See devices and read logs (except Security)']
        ], 'Roles in an organization') + prose('<p>Members are invited by email (invitation valid for 7 days); there is no open sign-up. One account can belong to several organizations, with a role in each.</p>')
      },
      {
        title: 'What do you set customer by customer?',
        body: cards([
          { icon: 'i-policy', title: 'Features', text: 'Turn off remote control, terminal, scripts, files, packages and updates, or logs for a whole organization.' },
          { icon: 'i-vpn-key', title: 'IP list', text: 'The console and its API answer only the addresses listed for the organization.' },
          { icon: 'i-history', title: 'Terminal recording', text: 'On by default, can be turned off per organization.' },
          { icon: 'i-screen-share', title: 'Consent', text: 'Ask, notify or nothing, per device group.' },
          { icon: 'i-download', title: 'Android download page', text: 'One permanent link per organization, password-protected if needed.' },
          { icon: 'i-policy', title: 'AI agent access', text: 'Off by default, opened organization by organization.' }
        ], L)
      },
      {
        title: 'How do you start a new customer?',
        alt: true,
        body: prose('<p>The instance administrator creates the organization and invites its members; an enrollment token and an install command are then enough for each device, with no network setup at the customer site. See <a href="/en/features/agent/">the agent and enrollment</a>.</p>')
      }
    ]
  },

  securite: {
    path: '/en/security/',
    crumb: 'Security',
    title: 'PALMI security: outbound connection, pinned TLS, audit',
    description: 'How PALMI protects your fleet: connection opened by the agent, pinned TLS 1.3, two-factor authentication, IP list, audit log, open code, and its limits.',
    kick: 'Security',
    h1: 'An agent that runs as SYSTEM should be readable.',
    lede: 'The PALMI agent opens an encrypted connection to your server by itself: no port is opened at the customer site. It accepts only the certificate pinned at install time, actions on the fleet go through an authenticated account and leave a trace in the audit log, and the agent’s code is public.',
    resume: 'Outbound connection, pinned TLS, two-factor authentication, audit.',
    body: [
      {
        title: 'How does the agent connect to the server?',
        body: table(['Mechanism', 'What PALMI does'], [
          ['Connection direction', 'The agent opens an outbound connection to the server (usually on port 443); it opens no listening port on the device'],
          ['Encryption', 'TLS 1.3 only, from the agent to the PALMI server; the proxy in front does not open it'],
          ['Server check', 'The agent accepts only the certificate whose SHA-256 fingerprint was pinned at install time, without asking any certificate authority; a proxy that reissues certificates makes the connection fail'],
          ['Agent identity', 'Ed25519 signature authentication with replay protection; no client certificate'],
          ['Agent private key', 'Created on the device and never sent to the server. Encrypted by Windows (DPAPI) for the SYSTEM account; a file reserved for the agent on other systems. An administrator of the device can copy it: no security chip is used'],
          ['Enrollment token', 'Shown only once, stored as a hash, never passed as a command argument']
        ], 'Connection between the agent and the server') + prose('<p>The desktop and terminal relay adds no end-to-end encryption between the browser and the agent. The browser talks HTTPS to the proxy, which reaches the PALMI services over HTTP on the server’s internal network; the agent talks TLS to the server. The server therefore sees what it relays: screen, terminal, scripts and files.</p>')
      },
      {
        title: 'How is console access protected?',
        alt: true,
        body: points([
          { icon: 'i-vpn-key', title: 'Two-factor authentication', text: 'Authenticator app (TOTP) and backup codes.' },
          { icon: 'i-apartment', title: 'Invitation-only accounts', text: 'No open sign-up; password of at least 12 characters, verified address, rate limiting.' },
          { icon: 'i-policy', title: 'IP list per organization', text: 'IPv4 and IPv6, CIDR ranges, optional expiry; each change is logged.' },
          { icon: 'i-check-circle', title: 'Roles', text: 'Four roles per organization, decided in a single place on the server.' }
        ])
      },
      {
        title: 'How are actions tracked?',
        body: cards([
          { icon: 'i-history', title: 'Audit log', text: 'Successes, failures and refusals; a change to the fleet and its entry are committed together.', href: '/en/features/audit-log/' },
          { icon: 'i-terminal', title: 'Recorded terminal sessions', text: 'Output and keystrokes, replayed only by owners and administrators.', href: '/en/features/remote-terminal/' },
          { icon: 'i-screen-share', title: 'Consent to remote control', text: 'Ask, notify or nothing, set per device group.', href: '/en/features/remote-desktop/' }
        ], L)
      },
      {
        title: 'Are the agent binaries signed?',
        alt: true,
        body: table(['System', 'Status'], [
          ['Windows', 'Authenticode-signed with Azure Artifact Signing, publisher PULSE MyIT, timestamped, since version 0.14; SmartScreen reputation builds up over time'],
          ['macOS', 'Signed with a stable internal certificate, without Developer ID or notarization: Gatekeeper warns on first launch'],
          ['Linux', 'Binary and packages not signed at this time; automatic updates are checked, see below'],
          ['Android', 'Signed APK, required by the system'],
          ['All', 'The console shows the binary’s SHA-256 hash, to check on the device']
        ], 'Signing of the agent binaries') + prose('<p>During an automatic update, a Windows, Linux or macOS agent in version 0.17.25 or later refuses a version without an Ed25519 signature valid for its system; it holds the accepted public keys. It then checks the size and the SHA-256 hash of the file. An older agent only checks the size and the hash given by your server. An earlier signed version is still accepted. The Android agent checks the hash and the signer.</p>')
      },
      {
        title: 'How do you report a vulnerability?',
        id: 'vulnerabilite',
        body: prose(`<p><strong>Do not open a public issue.</strong> Use ${a(LIENS.signalement, 'GitHub private reporting')} or write to <a href="mailto:${LIENS.courriel}">${LIENS.courriel}</a>. Acknowledgment within 5 business days; the security advisory is published with the fixed version. Only the latest published version receives security fixes. Details: ${a(LIENS.securite, 'security policy')} (in French).</p>`)
      }
    ]
  },

  'open-source': {
    path: '/en/open-source/',
    crumb: 'Open source',
    title: 'PALMI, open-source software under AGPL-3.0, agent included',
    description: 'PALMI is open-source software under the AGPL-3.0 license, agent included: no feature held back, self-hosting without third-party accounts, and what PALMI does not do.',
    kick: 'Open source',
    h1: 'You can read the fleet. And the code.',
    lede: 'PALMI is open-source software published under the GNU AGPL-3.0 license, agent included. The open-source version is the complete version: no feature is held back for a paid offer, and self-hosting needs no third-party account.',
    resume: 'AGPL-3.0, agent included, no feature held back.',
    ctas: [{ href: LIENS.code, text: 'View the source code', primary: true }, { href: '/en/docs/', text: 'Install step by step' }],
    body: [
      {
        title: 'Why open code?',
        body: prose('<p>The agent runs with SYSTEM (or root) rights on each device: it is the most privileged component of the fleet. Readable code is the only way to answer a customer who asks exactly what the binary installed on their computers does.</p>')
      },
      {
        title: 'What does the license say?',
        alt: true,
        body: table(['Point', 'Answer'], [
          ['License', `GNU Affero General Public License, version 3 only (${a(LIENS.licence, 'AGPL-3.0-only')})`],
          ['Scope', 'Agent, server services, console and this site'],
          ['Reserved features', 'None: no open core, no enterprise edition, no paid feature'],
          ['What is sold', 'The hosted offer by Pulse myIT, and services set out in the order (migration, agent installation, training…), for those who want them'],
          ['Trademarks', 'The PALMI name and logo are not granted by the license'],
          ['Third-party components', `Listed in the ${a(LIENS.notice, 'NOTICE')} file`]
        ], 'PALMI license')
      },
      {
        title: 'What does PALMI not do?',
        body: points([
          { icon: 'i-policy', title: 'No monitoring or alerting', text: 'No ticketing or CMDB either, and no managed backup or antivirus.' },
          { icon: 'i-computer', title: 'No Intel AMT, no iOS agent', text: 'No out-of-band management; iOS and iPadOS are not supported.' },
          { icon: 'i-screen-share', title: 'No desktop app for technicians', text: 'Everything happens in the web console.' },
          { icon: 'i-terminal', title: 'No script engine in the agent', text: 'The agent starts the system’s own interpreter.' }
        ])
      },
      {
        title: 'How do you contribute?',
        alt: true,
        body: prose(`<p>The ${a(LIENS.contribuer, 'contribution guide')} (in French) explains the process: an issue first, tests in every contribution, Conventional Commits messages. Contributions are published under AGPL-3.0. To run the code yourself, follow the <a href="/en/docs/">self-hosting documentation</a>. Vulnerabilities are reported privately: see <a href="/en/security/#vulnerabilite">the Security page</a>.</p>`)
      }
    ]
  },

  hebergement: {
    path: '/en/hosting/',
    crumb: 'Hosting',
    title: 'Hosting PALMI: on your server or hosted for you',
    description: 'Install PALMI on your Linux server with Docker Compose, without third-party accounts, or let Pulse myIT host it: the same open-source software either way.',
    kick: 'Hosting',
    h1: 'On your server, or hosted for you.',
    lede: 'PALMI installs right now on your own Linux server with Docker Compose, without any third-party account. The hosted offer, whose hosting in France by Pulse myIT is planned, is not open yet: a waitlist lets you hear when it opens. It is the same open-source software either way, with the same features.',
    resume: 'Self-hosting with Docker Compose now; the offer hosted by Pulse myIT soon.',
    ctas: [{ href: lienInstallation(L), text: 'Installation guide', primary: true }, { href: '#offre-hebergee', text: 'Hosted offer' }],
    body: [
      {
        title: 'What do you need to host PALMI yourself?',
        id: 'auto-hebergement',
        body: table(['Item', 'Requirement'], [
          ['Server', 'Linux, amd64 or arm64; 2 vCPUs and 4 GB of memory for about a hundred agents'],
          ['Software', 'Docker Engine 27 or later, Docker Compose v2'],
          ['Network', 'Only inbound ports 80 and 443; two DNS names, for the console and for the agents'],
          ['Certificates', 'Obtained automatically (ACME)'],
          ['Email', 'Optional SMTP server'],
          ['Services', 'PostgreSQL, the PALMI server, the console and the Caddy proxy, run by Docker Compose'],
          ['Images', 'Published for amd64 on a public registry, with no account; on an arm64 server, built on site']
        ], 'Self-hosting requirements') + prose(`<p>Installation is done on the command line, with no secret passed as an argument; backup and restore are documented. See the ${a('/en/docs/', 'step-by-step self-hosting documentation')}, and the ${a(LIENS.installationDepot, 'installation and operations guide')} of the repository (in French) for the detail.</p>`)
      },
      {
        title: 'How do you get the agent?',
        id: 'agent',
        alt: true,
        body: prose(`<p>Devices get the agent from the console: at enrollment, it offers the file and install command for the chosen system, from the versions the instance administrator has published there. For a self-hosted instance, the binaries of each version (since 0.16.0) are published openly, with no account, with their SHA-256 fingerprints, on Pulse myIT’s delivery platform; the administrator then publishes them in their console. Their address is in the ${a(lienInstallation(L), 'installation guide')}, or on request at <a href="mailto:${LIENS.courriel}">${LIENS.courriel}</a>. See <a href="/en/features/agent/">the agent and enrollment</a>.</p>`)
      },
      {
        title: 'What will the hosted offer include?',
        id: 'offre-hebergee',
        body: table(['Point', 'Offer hosted by Pulse myIT'], [
          ['Software', 'The same open-source software, with the same features'],
          ['Service', 'Hosting and updates; migration, agent installation, training and specific assistance only if the order includes them'],
          ['Hosting', 'Hosting in France is planned; the provider and data scope will be confirmed before launch.'],
          ['Availability', `Not open yet: waitlist; planned pricing from ${eur(T.cloud.mensuel, L)} per device per month excluding VAT (<a href="/en/pricing/">Pricing</a>)`],
          ['Ordering', 'On quotation, for business customers; no online sign-up'],
          ['Contract', 'Contract terms and renewal arrangements will be provided before launch'],
          ['Assistance', 'Business days, 9 am to 6 pm, with no guaranteed response time'],
          ['Terms', 'See the <a href="/juridique/cgv.html" hreflang="fr">terms of sale</a> (in French)']
        ], 'Hosted offer') + prose(`<p>Join the waitlist to hear when it opens.</p>
<p class="ctas">${boutonsAttente(L)}</p>`)
      },
      {
        title: 'Can you switch from one to the other?',
        alt: true,
        body: prose('<p>It is the same software on both sides. At the end of a hosted contract, the terms of sale provide for handing over the data that can be exported in the existing formats: the device list as CSV, and Windows event logs as CSV or JSON, device by device. The organization’s audit log can be exported as CSV from the console, and so can the software list, device by device. Terminal recordings and the rest of the detailed inventory cannot be exported.</p>')
      }
    ]
  },

  tarifs: {
    path: '/en/pricing/',
    crumb: 'Pricing',
    title: 'PALMI pricing: free open source now, SaaS coming soon',
    description: `Self-hosted PALMI is free and unlimited right now. The SaaS, planned from ${eur(T.cloud.mensuel, L)} per device per month excluding VAT, opens via a waitlist.`,
    kick: 'Pricing',
    h1: 'Free on your server now, as SaaS soon.',
    lede: `Self-hosted PALMI, under the AGPL-3.0 license, is available right now: free, unlimited, every feature included. The SaaS, whose hosting in France by Pulse myIT is planned, is not open yet; its planned pricing starts at ${eur(T.cloud.mensuel, L)} per device per month excluding VAT. A waitlist is open.`,
    resume: `Free self-hosted open source now; SaaS planned from ${eur(T.cloud.mensuel, L)} per device per month excluding VAT.`,
    ctas: [{ href: lienInstallation(L), text: 'Self-host PALMI', primary: true }, { href: bouton('listeAttente', L), text: 'Request to join the SaaS waitlist' }],
    body: [
      {
        title: 'What is available now?',
        body: table(['Offer', 'Price excl. VAT', 'Terms'], [
          ['Open source (self-hosted)', 'Free', 'Unlimited, on your server, AGPL-3.0 license, every feature'],
          ['Open-source support', `${T.support.map((n) => eur(n.prix, L)).join(' or ')} per month per instance`, 'For a self-hosted instance (<a href="#support">what each level includes</a>)']
        ], 'Offers available') + prose(`<p>The open-source edition installs without us: see the ${a(lienInstallation(L), 'installation guide')} and the <a href="/en/hosting/">Hosting</a> page.</p>`)
      },
      {
        title: 'What does open-source support include?',
        id: 'support',
        body: prose(`<p>${SUPPORT.en.gratuit}</p>`) + niveauxSupport(L) + prose(`<p>${SUPPORT.en.limites}</p>`) + `\n<p class="vsnote">${SUPPORT.en.note}</p>`
      },
      {
        title: 'Planned pricing at SaaS launch',
        id: 'saas',
        body: table(['Offer', 'Planned price excl. VAT', 'Planned terms'], [
          ['SaaS', `${eur(T.cloud.mensuel, L)} per device per month`, 'From 1 device, no minimum'],
          ['SaaS, annual payment', `${eur(T.cloud.annuel, L)} per device per month`, 'Amount per month, with annual payment'],
          [`SaaS, ${T.cloud.palier.de} to ${T.cloud.palier.a} devices`, `${eur(T.cloud.palier.mensuel, L)} per device per month; ${eur(T.cloud.palier.annuel, L)} with annual payment`, `For each device beyond the ${T.cloud.palier.de - 1}th (progressive); on quotation beyond ${T.cloud.devisAuDela}`]
        ], 'Planned SaaS pricing, prices excluding VAT') + prose('<p>The SaaS is not open yet: these are the prices planned at launch, excluding VAT. Migration, agent installation, training and specific assistance remain on quotation.</p>')
      },
      {
        title: 'What is included?',
        body: points([
          { icon: 'i-apartment', title: 'Unlimited users', text: 'As many technicians as you need, with no per-user cost.' },
          { icon: 'i-check-circle', title: 'Every feature', text: 'No reserved feature, self-hosted or as SaaS.' },
          { icon: 'i-policy', title: 'Unlimited AI agents, your AI over MCP', text: 'Your own AI connects over MCP, at no extra cost.' },
          { icon: 'i-dns', title: 'Hosting in France planned', text: 'The provider and data scope will be confirmed before launch.' }
        ]) + prose(`<p><strong>${MENTION_MCP.en.inclus}</strong> Applies to every offer: self-hosted open source, SaaS and support. ${MENTION_MCP.en.fournisseur} <a href="/en/features/ai-agents/">See the AI agents page</a>.</p>`)
      },
      {
        title: 'How much for my fleet, as SaaS?',
        body: table(['Devices', 'Monthly payment, excl. VAT per month', 'Annual payment, excl. VAT per month'], T.exemples.map((n) => [String(n), eur(mensuelCloud(n), L), eur(mensuelCloud(n, true), L)]), 'Examples of planned monthly prices') + prose(`<p>Calculation: the first ${T.cloud.palier.de - 1} devices at ${eur(T.cloud.mensuel, L)} (${eur(T.cloud.annuel, L)} annually), each further device at ${eur(T.cloud.palier.mensuel, L)} (${eur(T.cloud.palier.annuel, L)} annually).</p>`)
      },
      {
        title: 'How do you hear when it opens?',
        id: 'liste-attente',
        body: prose('<p>Join the waitlist: we will write to you when the SaaS opens.</p>') + formulaireTarifs('listeAttente', L)
      },
      {
        title: 'A question, a quotation?',
        id: 'nous-contacter',
        body: prose('<p>For self-hosted PALMI support or a one-off service, contact us for a quote. Online sign-up is unavailable. The “Support PALMI” annex attached to your support quote sets out what’s included and the terms that apply.</p>') + formulaireTarifs('contact', L)
      }
    ]
  },

  faq: {
    menu: 'FAQ',
    path: '/en/faq/',
    crumb: 'FAQ',
    title: 'Frequently asked questions about PALMI',
    description: 'Is PALMI free, do you need to open a port at the customer site, which systems, is the user told: short answers to frequently asked questions.',
    kick: 'FAQ',
    h1: 'Frequently asked questions about PALMI.',
    lede: 'PALMI is an open-source (AGPL-3.0) console for device management and remote control, built to manage the computers of several customers from one place. Here are short answers to the most frequent questions, with a link to the details.',
    resume: 'Short answers: price, network, systems, consent, security.',
    faq: [
      {
        titre: 'Choosing an RMM',
        questions: [
          { q: 'Which open source RMM for an MSP?', a: '<p>PALMI is an open source RMM (AGPL-3.0, agent included) built for IT providers: one isolated organization per customer, with its members, roles, settings and audit log, all managed from one console. It does no monitoring or alerting and no ticketing: those needs stay with other tools. <a href="/en/msp/">IT providers and MSPs</a>.</p>' },
          { q: 'Is there a self-hosted alternative to TeamViewer?', a: '<p>PALMI runs on your own Linux server (Docker Compose) and takes control of the screen of Windows, Linux, macOS or Android devices from the browser, with nothing to install on the technician side; the user’s consent is set per group. It is not a clone: no desktop app for technicians, no iOS agent, and the desktop relay is not end-to-end encrypted between the browser and the agent. <a href="/en/compare/palmi-vs-teamviewer/">PALMI vs TeamViewer</a>.</p>' },
          { q: 'Is there a French open-source RMM, hosted in France?', a: '<p>PALMI is open-source software (AGPL-3.0) published by Pulse myIT, a company based in Clisson, in Loire-Atlantique, France. When you self-host, the server is yours: it is in France if you put it there. The offer hosted by Pulse myIT, whose hosting in France is planned, is not open yet; a waiting list lets you be told when it is. <a href="/en/hosting/">Hosting</a>.</p>' }
        ]
      },
      {
        titre: 'The product',
        questions: [
          { q: 'What is PALMI?', a: '<p>PALMI is an open-source web console for device management and remote control: remote desktop and terminal, scripts, software deployment, Windows updates and event logs, audit log. An agent installed on each device connects it to the server. <a href="/en/features/">All features</a>.</p>' },
          { q: 'Is PALMI an RMM?', a: `<p>Yes: PALMI is an open source RMM (AGPL-3.0), a web console for device management and remote control of workstations and servers, for IT providers (MSPs) and IT departments. It does not cover ticketing or monitoring and alerting. ${a('/en/features/', 'Features')}.</p>` },
          { q: 'How do you install PALMI?', a: `<p>On a Linux server with Docker: the install.sh script pulls the public images, starts the stack and creates the first administrator. You need two DNS names and ports 80 and 443 open. Then an agent is installed on each Windows, Linux, macOS or Android device with an enrollment token. ${a(lienInstallation(L), 'Step-by-step installation')}.</p>` },
          { q: 'Is PALMI free?', a: `<p>The software is open source, under AGPL-3.0, and can be self-hosted for free, with no limit, no paid feature and no third-party account. The SaaS, whose hosting in France by Pulse myIT is planned, is not open yet: its planned pricing starts at ${eur(T.cloud.mensuel, L)} per device per month excluding VAT, with a waitlist. Open-source support and services (migration, installation, training) are paid. <a href="/en/pricing/">Pricing</a>.</p>` },
          { q: 'What does PALMI not do?', a: '<p>No ticketing, no CMDB, no monitoring or alerting, no managed backup or antivirus, no Intel AMT, no desktop app for technicians, no iOS agent. <a href="/en/open-source/">Open source</a>.</p>' },
          { q: 'How many devices?', a: '<p>PALMI is designed for about a hundred agents per instance, and must handle a thousand without a rewrite. A server with 2 vCPUs and 4 GB of memory is enough for about a hundred agents.</p>' }
        ]
      },
      {
        titre: 'Network and systems',
        questions: [
          { q: 'Do you need to open a port at the customer site?', a: '<p>No. The agent opens an outbound connection to the server, usually on port 443, and opens no listening port on the device. <a href="/en/security/">Security</a>.</p>' },
          { q: 'Which systems are supported?', a: '<p>Windows 10 and 11, Windows Server; Debian, Ubuntu, Rocky Linux, AlmaLinux and Fedora; the two latest macOS versions; Android 10 or later for attended support. iOS and iPadOS are not supported. <a href="/en/features/agent/">The agent</a>.</p>' },
          { q: 'Does remote desktop work on Linux?', a: '<p>Yes, in an X11 session, or on Wayland with GNOME or KDE Plasma. <a href="/en/features/remote-desktop/">Remote desktop</a>.</p>' }
        ]
      },
      {
        titre: 'Security and traceability',
        questions: [
          { q: 'Is the user told about remote control?', a: '<p>Depending on the device group setting: they must accept, they are only notified, or nothing (meant for servers and computers without a user). On Android, they always accept. <a href="/en/features/remote-desktop/">Remote desktop</a>.</p>' },
          { q: 'Are actions tracked?', a: '<p>Yes. Actions on the fleet, accounts and access, successful or refused, are written to the organization’s audit log, and terminal sessions are recorded by default. <a href="/en/features/audit-log/">Audit log</a>.</p>' },
          { q: 'Is traffic encrypted?', a: '<p>Yes: TLS 1.3 between the agent and the server, with a certificate pinned at install time and an agent identity checked by Ed25519 signature, and HTTPS between the browser and the server. This is not end-to-end encryption between the browser and the agent: the server sees what it relays. <a href="/en/security/">Security</a>.</p>' },
          { q: 'Does the console have two-factor authentication?', a: '<p>Yes: authenticator app (TOTP) and backup codes. Passkeys are not offered yet.</p>' },
          { q: 'Can you restrict console access by IP address?', a: '<p>Yes, with an IP list for each organization (IPv4, IPv6, CIDR ranges). <a href="/en/msp/">IT providers and MSPs</a>.</p>' },
          { q: 'Can you connect an AI assistant?', a: '<p>Yes, through an MCP server that is off by default. The assistant reads the fleet and can propose a script; nothing runs until a person approves it in the console. <a href="/en/features/ai-agents/">AI agents</a>.</p>' }
        ]
      }
    ],
    body: []
  },

  plan: {
    path: '/en/sitemap/',
    crumb: 'Site map',
    title: 'Site map · PALMI',
    description: 'Every page of the PALMI website: features, IT providers and MSPs, security, open source, hosting, frequently asked questions, legal pages.',
    kick: 'Site map',
    h1: 'Site map.',
    lede: 'Every page of the PALMI website, the open-source console for device management and remote control.',
    resume: 'Every page of the site.',
    final: false,
    body: []
  },

  introuvable: {
    path: '/en/',
    crumb: 'Page not found',
    title: 'Page not found · PALMI',
    description: 'This page does not exist or has moved.',
    kick: 'Error 404',
    h1: 'Page not found',
    lede: 'The address does not exist or has changed. These three pages lead to the whole site.',
    resume: '',
    body: []
  }
}
