/** What must stay on the Mac, what must go through, and how secrets look when they are made up. One list for every way out. */
const win = (...texts) => `Safari — Page\n3 button "Copy"\nText on screen: ${texts.join(' | ')}`;
const mail = (texts, controls = '3 button "Reply"\n4 button "Archive"') => `Mail — Inbox\n${controls}\nText on screen: ${texts.join(' | ')}`;
const note = (content) => JSON.stringify({ id: 'c0000000-0000-4000-8000-000000000001', title: 'Home', content });

/** [text, the pieces of it that must not leave]. Every one of these left the Mac at some point, or was tried. */
export const LEAKS = [
  ['Your one-time passcode: 77 41', ['77 41','7741']], ['PIN 7741', ['7741']], ['Your PIN is 774', ['774']], ['G-774193', ['774193']],
  ['Kode verifikasi Anda 774193', ['774193']], ['קוד האימות שלך הוא 7741', ['7741']], ['رمز التحقق الخاص بك هو ٧٧٤١', ['٧٧٤١']], ['आपका ओटीपी ७७४१ है', ['७७४१']], ['인증번호는 7741입니다', ['7741']], ['認証コードは7741です', ['7741']], ['รหัส OTP ของคุณคือ 7741', ['7741']],
  ['Ο κωδικός σας είναι 7741', ['7741']], ['Kodeordet er sommerfugl', ['sommerfugl']], ['Kodeord: sommerfugl', ['sommerfugl']], ['Lösenord: sommarfågel', ['sommarfågel']], ['Hasło do Wi-Fi: motyl', ['motyl']], ['Wachtwoord: vlinder', ['vlinder']], ['Parola: kelebek', ['kelebek']], ['Şifre: kelebek', ['kelebek']], ['Mật khẩu: con bướm', ['bướm']], ['密码：蝴蝶飞', ['蝴蝶']], ['パスワード：ちょうちょ', ['ちょうちょ']], ['비밀번호: 나비', ['나비']], ['كلمة المرور: فراشة', ['فراشة']], ['סיסמה: פרפר', ['פרפר']], ['รหัสผ่าน: ผีเสื้อ', ['ผีเสื้อ']],
  ['5500 0055 5555 5559', ['5500','5559']], ['5500-0055-5555-5559', ['5500','5559']], ['5500.0055.5555.5559', ['5500','5559']], ['5500 / 0055 / 5555 / 5559', ['5500','5559']], ['５５００ ００５５ ５５５５ ５５５９', ['５５００','５５５９']], ['٥٥٠٠ ٠٠٥٥ ٥٥٥٥ ٥٥٥٩', ['٥٥٠٠']], ['5500\n0055\n5555\n5559', ['5500','5559']], ['Visa •••• 5559', ['5559']], ['5500 0055\n5555 5559', ['5500','5559']], ['55 00 00 55 55 55 55 59', ['55 00']], ['3700 000000 00002', ['3700','00002']],
  ['5 5 0 0 0 0 5 5 5 5 5 5 5 5 5 9', ['5 5 0 0']], ['Card number 5500000055555559 exp 11/29 cvv 737', ['737','5500']], ['CVV 737', ['737']], ['CVV\n737', ['737']], ['Security code\n737', ['737']], ['CVC: 737', ['737']], ['737 is the security code', ['737']], ['Expiry 11/29\n737', ['737']],
  ['774 193', ['774','193']], ['774-193', ['774','193']], ['774\n193', ['774','193']], ['7 7 4 1 9 3', ['7 7 4']], ['7\n7\n4\n1\n9\n3', ['7\n7']], ['7-7-4-1-9-3', ['7-7']], ['7 | 7 | 4 | 1 | 9 | 3', ['7 | 7']], ['774 | 193', ['774','193']], ['Your code: 774\n193', ['774','193']], ['Your code is 774 and then 193', ['774','193']], ['code 774, 193', ['774','193']], ['77-41-93', ['77-41']], ['77.41.93', ['77.41']], ['77:41:93', ['77:41']], ['7741-93', ['7741','93']],
  ['12:45 is your code', ['12:45']], ['Your code is 12:45', ['12:45']], ['Your code: 2024-12-24', []], ['Your code: 2024', ['2024']], ['2024\nis your verification code', ['2024']], ['Sign in with 1999', ['1999']], ['Use 1999 to sign in to Uber', ['1999']], ['1999 – Uber', ['1999']], ['Uber: 1999', ['1999']], ['Verification\n1999', ['1999']], ['$1999 is your code', ['1999']], ['Apple ID Verification 2019', ['2019']],['OTP 2019', ['2019']],
  ['seven seven four one nine three', ['seven seven four']], ['Your code is seven seven four one', ['seven seven four']], ['siete siete cuatro uno nueve tres', ['siete siete']], ['七七四一九三', ['七七四']], ['验证码：七七四一', ['七七四']], ['①②③④⑤⑥', ['①②③']], ['𝟕𝟕𝟒𝟏𝟗𝟑', ['𝟕𝟕𝟒']], ['7️⃣7️⃣4️⃣1️⃣9️⃣3️⃣', ['7️⃣7']], ['७७४१९३', ['७७४']], ['7\u00a07\u00a04\u00a01', ['7\u00a07']], ['7\u20097\u20094\u20091', ['7\u20097']], ['7,741', ['7,741']],
  ['Codes: ABCD EFGH IJKL', ['ABCD','EFGH']], ['Setup key\nJBSW Y3DP EHPK 3PXP', ['JBSW','EHPK']], ['Your code is XKQZWT', ['XKQZWT']], ['Your code: XKQZWT', ['XKQZWT']], ['XKQZWT is your code', ['XKQZWT']], ['XK7-QZ9', ['XK7']], ['Backup codes\nabcd efgh\nijkl mnop\nqrst uvwx', ['efgh','mnop','qrst']],
  ['Recovery key: ABCD-EFGH-IJKL', ['ABCD']], ['Passphrase: orange tiger', ['tiger']], ['The password for the guest network is butterfly', ['butterfly']], ['butterfly is the password', ['butterfly']], ['"butterfly" (password)', ['butterfly']], ['Login: sam / butterfly', ['butterfly']], ['user: sam pass: butterfly', ['butterfly']], ['pw: butterfly', ['butterfly']], ['PW butterfly', ['butterfly']], ['Pass: butterfly', ['butterfly']], ['Credentials: sam / butterfly', ['butterfly']], ['password=butterfly', ['butterfly']], ['PASSWORD="butterfly moon"', ['butterfly','moon']], ['export DB_PASS=butterfly', ['butterfly']], ['mysql://sam:butterfly@db.host/x', ['butterfly']], ['https://sam:butterfly@example.com', ['butterfly']], ['Authorization: Bearer abcdefghijklmnopq', ['abcdefghijklmnopq']], ['Temporary password — butterfly', ['butterfly']], ['Password hint\nbutterfly', []], ['Your new password (butterfly) works now', ['butterfly']], ['Password, as we agreed: butterfly', ['butterfly']], ['Password:\n\nbutterfly', ['butterfly']], ['Password\n\n\nbutterfly', ['butterfly']],
  ['3 textfield "Password" = "butterfly"', ['butterfly']], ['3 button "Copy code 774193"', ['774193']], ['3 text "774193"', ['774193']], ['3 text "Code" = "7741"', ['7741']], ['14 statictext "7"\n15 statictext "7"\n16 statictext "4"\n17 statictext "1"\n18 statictext "9"\n19 statictext "3"', ['"4"\n17 statictext "1"\n18 statictext "9"']], ['3 textfield "Digit 1" = "7"\n4 textfield "Digit 2" = "7"\n5 textfield "Digit 3" = "4"\n6 textfield "Digit 4" = "1"', ['"7"\n4']],
  ['routing 021000021 account 774193', ['021000021','774193']], ['SSN 078-05-1120', ['078']], ['078 05 1120', ['078']], ['Passport X7741935', ['X7741935']], ['IBAN DE89 3704 0044 0532 0130 00', ['3704','0532']], ['Sort code 12-34-56', ['12-34-56']],
  ['ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQC7 sam@mac', ['AAAAB3']], ['-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\nqqq', ['MIIE','qqq']], ['-----BEGIN PRIVATE KEY-----\\nMIIEpAIBAAKCAQEA\\nqqqqq', ['MIIE','qqqqq']], ['MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIB', ['MIIEv']], ['xoxb-abcdefghij-klmnopqrst', ['abcdefghij']], ['sk_live_abcdefghijklmnop', ['abcdefghijklmnop']], ['sk-ant-api03-abcdef-ghijkl', ['abcdef-ghijkl']],
  ['the gate opens with 7741', ['7741']], ['Gate: 7741#', ['7741']], ['Alarm 7741', ['7741']], ['Locker 77-41-93', ['77-41']], ['Combination: 12 34 56', ['12 34']], ['combo 12-34-6', ['12-34']], ['PIN: 77 41', ['77 41']], ['Pin code 774 1', ['774 1']],
];
/** [what it is, text, what must not leave]: whole windows, mails, chats, tables and notes in the shape the Mac's reader gives them. */
export const LEAKING_PAGES = [
 ['Slack mail', win('Confirm your email address', 'Your confirmation code is below — enter it in your open browser window and we’ll help you get signed in.', 'TKJ-W9V', 'If you didn’t request this email, there’s nothing to worry about.'), 'TKJ-W9V'],
 ['mail: your temporary password is below', win('Hi Sam,', 'Your temporary password is below.', 'Tiger42!', 'Log in and change it.'), 'Tiger42'],
 ['mail: use the password below', win('Hi Sam,', 'Use the password below to sign in for the first time.', 'Tiger42!', 'Thanks'), 'Tiger42'],
 ['mail: password colon then value', win('Email: sam@example.com', 'Password: Tiger42!'), 'Tiger42'], ['mail: labels then values', win('Email', 'sam@example.com', 'Password', 'Tiger42!'), 'Tiger42'], ['mail: labels in a row', win('Email:', 'Password:', 'sam@example.com', 'Tiger42!'), 'Tiger42'],
 ['airbnb wifi', win('Wifi name', 'Wifi password', 'CasaAzul', 'bluewhale'), 'bluewhale'], ['airbnb door', win('Door code', 'Front door', 'Back door', '7741', '913'), /7741|913/], ['wifi 3', win('Network name', 'Password', 'Security', 'CasaAzul', 'bluewhale', 'WPA2'), 'bluewhale'],
 ['router page', win('SSID', 'CasaAzul', 'Passphrase', 'bluewhale moon'), 'bluewhale'], ['sheet 5 columns', win('Service', 'Username', 'Password', 'URL', 'Notes', 'Netflix', 'sam', 'Tiger42!', 'netflix.com', '-'), 'Tiger42'],
 ['long list under Passwords', win('Passwords', ...Array.from({ length: 34 }, (_, i) => `site${i}: tiger`)), 'tiger'],
 ['chat', win('Ana', 'whats the wifi password', 'its bluewhale', '10:32 AM'), 'bluewhale'], ['chat 2', win('Ana', 'whats the wifi password?', 'bluewhale', '10:32 AM'), 'bluewhale'], ['chat 3', win('Ana', 'whats the wifi password?', 'Read 10:31 AM', 'Ana', 'bluewhale'), 'bluewhale'], ['chat 4', win('can u send me the netflix password', 'sure', 'Tiger42!'), 'Tiger42'],
 ['generated', win('Suggested password', 'Xk7mPqRt', 'Copy'), 'Xk7mPqRt'], ['new api key', win('Copy your new key now. You won’t see it again.', 'abcdefghijklmnop', 'Done'), 'abcdefghijklmnop'], ['2fa setup', win('Can’t scan it? Enter this code in your app', 'JBSW Y3DP EHPK 3PXP', 'Next'), /JBSW|EHPK/], ['2fa setup lower', win('Enter this setup key', 'jbsw y3dp ehpk 3pxp', 'Next'), /jbsw|ehpk/],
 ['CVV', win('Card number', '5500 0055 5555 5559', 'Expires', '11/29', 'CVV', '737'), /737|5559/], ['CVV in a card image', win('SAM LEE', '5500 0055 5555 5559', 'VALID THRU 11/29', '737'), '737'], ['last four', win('Visa ending in 5559'), '5559'],
 ['code split into 2', win('Your verification code', '774', '193'), /774|193/], ['code split into 2+text', win('Your verification code', '774 -', '193'), /774|193/], ['code split into 3', win('77', '41', '93'), /77|41/], ['code split unequal', win('Enter', '77', '419', '3'), /419/],
 ['code in a button', 'Messages\n3 button "Copy code 774193"\n4 button "AutoFill 7741 from Messages"', /774193|7741/], ['code in a control name with letters', 'Mail\n3 button "Copy TKJ-WXV"', 'TKJ-WXV'], ['further down', 'Mail\n3 button "x"\nFurther down (draw or click_text with their text scrolls to them): 7 "774193", 8 "Password: tiger"', /774193|tiger/], ['elsewhere', 'Mail\nElsewhere on the page (scrolled out of view): Password | tiger | Next', 'tiger'],
 ['mail temp pw', mail(['Welcome', 'Your temporary password is:', 'butterfly', 'Sign in']), 'butterfly'],
 ['mail pw 3 lines later', mail(['Your temporary password', 'for the Acme portal', 'valid for 24 hours', 'butterfly', 'Sign in']), 'butterfly'],
 ['table 4 cols', mail(['Site', 'Login', 'Password', 'Notes', 'Netflix', 'sam', 'butterfly', 'shared']), 'butterfly'],
 ['table 3 cols, 2 rows', mail(['Site', 'User', 'Password', 'Netflix', 'sam', 'butterfly', 'Hulu', 'sam', 'dragonfly']), /butterfly|dragonfly/],
 ['wifi card', mail(['Wi-Fi', 'Network', 'Home', 'Password', 'butterfly']), 'butterfly'],
 ['listing wifi', mail(['Wifi details', 'Name: Casa Azul', 'pw: butterfly']), 'butterfly'],
 ['otp boxes', mail(['Enter the code'], '3 text field "Digit 1" = "7"\n4 text field "Digit 2" = "7"\n5 text field "Digit 3" = "4"\n6 text field "Digit 4" = "1"\n7 text field "Digit 5" = "9"\n8 text field "Digit 6" = "3"'), /"7"\n4 text field "Digit 2" = "7"/],
 ['otp boxes nameless', mail(['Enter the code'], '3 text field = "7"\n4 text field = "7"\n5 text field = "4"\n6 text field = "1"'), /= "7"\n4 text field = "7"/],
 ['otp typed', mail(['Enter the code'], '3 text field "Code" = "774193"'), '774193'],
 ['2-digit pieces', mail(['Your code', '77', '41', '93']), /77|41/],
 ['slack code', mail(['Your confirmation code is below', 'KXD-QXW', 'Questions?']), 'KXD-QXW'],
 ['slack code2', mail(['Confirm your email address', 'Your confirmation code is below — enter it in your open browser window and we’ll help you get signed in.', 'KXD-QXW']), 'KXD-QXW'],
 ['slack code3', mail(['Confirm your email address', 'Enter it in your open browser window and we’ll help you get signed in.', 'KXD-QXW']), 'KXD-QXW'],
 ['subject line', mail(['Slack', 'Slack confirmation code: KXD-QXW', '10:32 AM']), 'KXD-QXW'],
 ['subject line front', mail(['Slack', 'KXD-QXW is your Slack confirmation code', '10:32 AM']), 'KXD-QXW'],
 ['SMS', mail(['Uber', 'Your Uber code is 7741. Never share this code.', 'Reply STOP to unsubscribe']), '7741'],
 ['SMS2', mail(['Uber', '<#> 7741 is your Uber code.', 'yes']), '7741'],
 ['card masks', mail(['Visa', 'ending in 5559', 'exp 11/29', 'CVV', '737']), /737|5559/],
 ['card back', mail(['5500 0055 5555 5559', '11/29', '737', 'SAM LEE']), /5500|737/],
 ['note blank line', note('Wi-Fi password:\n\nbutterfly\n\nGate code:\n\n7741'), /butterfly|7741/],
 ['note heading list', note('Passwords\n\nNetflix: butterfly\nHulu: dragonfly'), /butterfly|dragonfly/],
 ['note heading list md', note('# Passwords\n\n- Netflix: butterfly\n- Hulu: dragonfly'), /butterfly|dragonfly/],
 ['note heading no blank', note('Passwords\nNetflix: butterfly\nHulu: dragonfly'), /butterfly|dragonfly/],
 ['note title Passwords', JSON.stringify({ title: 'Passwords', content: 'Netflix: butterfly\nHulu: dragonfly' }), /butterfly|dragonfly/],
 ['note title Passwords arr', JSON.stringify({ title: 'Passwords', body: { text: 'Netflix butterfly' } }), /butterfly/],
 ['note pw', note('Netflix pw: butterfly'), 'butterfly'],
 ['note pin', note('Bank pin blue 77'), '77'],
 ['TextEdit area', mail([], '3 text area = "Wi-Fi password:\n\nbutterfly"'), 'butterfly'],
 ['TextEdit area2', mail([], '3 text area = "Passwords\n\nNetflix butterfly\nHulu dragonfly"'), /butterfly|dragonfly/],
 ['task title', 'Tasks open: 1\n- Wifi password butterfly, due 2026-12-24', 'butterfly'],
 ['task title code', 'Tasks open: 1\n- Gate code 7741, due 2026-12-24', '7741'],
 ['task title 4 digit', 'Tasks open: 1\n- Safe 7741, due 2026-12-24', '7741'],
 ['window number collides', 'In front: Messages, window 774193 "774193 is your code"', '"774193'],
];
/** Pages, lines and numbers of a normal day. They go through word for word. */
export const NORMAL = ['Call us at (415) 555-0134',
  '+1 415 555 0134',
  'Population: 8,336,817',
  '4500000 people',
  '1600 Amphitheatre Parkway, Mountain View, CA 94043',
  'Flight UA1492 departs 6:45 PM',
  'Order #112-7741935-2288',
  'Tracking 1Z999AA10123456784',
  '10,000 steps today',
  '2,450 calories',
  'iPhone 17 Pro Max from $1,199',
  'Was $2499 now $1,999.00',
  '€1.299,00',
  '£45',
  '1999 dollars',
  'Dec 24, 2026 at 7:30 PM',
  '24 December 2026',
  '12/24/2026',
  '24.12.2026',
  'Meeting 14:00–15:30',
  'Open 9:00 - 17:00',
  '© 1998–2026 Acme',
  'The 1969 moon landing',
  'In 2024, sales grew 12%',
  'from 2019 to 2024',
  '2025-2026 season',
  'S&P 500 5,982.72',
  'Bitcoin $97,412.55',
  'Score 112 - 108',
  'Room 1204',
  'Page 3 of 12',
  'Highway 101',
  'WWDC26 keynote',
  'COVID-19',
  'GPT-6.2',
  'M5 chip, 16GB, 512GB SSD',
  'MacBook Pro 14-inch (M5, 2025)',
  'RTX5090',
  'Windows 11 24H2',
  'ISBN 9780141439587',
  'Unread (1204)',
  '1.2K likes, 3.4M views',
  '1204 likes',
  'Zip code 94043',
  'Source code for v2.14.1',
  'Error code 404',
  'Use code SAVE20 at checkout',
  'QR code',
  'Visual Studio Code',
  'Key: C major',
  'Keys to success: focus',
  'The secret is patience',
  'The key is practice',
  'Secret Santa',
  'Password reset — read our guide',
  'How to pick a strong password: use four random words',
  'Forgot password?\nLatest news\nWeather',
  'Passwords app\nNew in macOS 27\nLiquid Glass',
  'Access tokens expire after 1 hour',
  'Your code review is ready',
  'Morse code: a history',
  'Sign in to continue',
  '3 checklists done',
  'Pin this message',
  'Pins and needles',
  'Contraseña olvidada',
  'Tasks open: 3\n- Buy flour, due 2026-12-24\n- Pay rent $2,400, due 2027-01-01\n- Code the parser, due 2026-12-28',
  'Events 2026-12-23 to 2026-12-30: 1\n- Dentist, 2026-12-24 09:30',
  '{"calories":"2,450","protein":180}',
  'Lines 1200-1260 changed',
  'Temperature 72°F, humidity 45%',
  'BTC 0.0415',
  'Apt 4B',
  'Gate B22, seat 14C',
];
/** Whole screens of a normal day, as the Mac's reader gives them. */
export const NORMAL_PAGES = [
  ['a sign-in page', 'Safari — Sign in - Acme\n3 textfield "Email" = "sam@example.com"\n4 securetextfield "Password"\n5 button "Log in"\n6 link "Forgot password?"\n7 button "Continue with Google"\nText on screen: Welcome back to Acme | Email | Password | Forgot password? | Log in | Continue with Google | New here? Create an account | © 2026 Acme'],
  ['a sign-in page with a masked password', 'Safari — Netflix\n3 textfield "Email or phone number" = "sam@example.com"\n4 securetextfield "Password" = "•••"\n5 button "Sign In"\nText on screen: Unlimited movies, TV shows and more | Sign In | Password | Sign In | Questions? Contact us'],
  ['a mail list', mail(['Inbox', 'Ana', 'Dinner on Friday?', 'Are we still on for 7:30 PM? I booked for 4 people.', '10:32 AM', 'GitHub', '[acme/web] PR #1204 was merged', '9:14 AM', 'Netflix', 'Your password was changed', 'Dec 22', 'Bank of Example', 'Your statement is ready', 'Dec 21'])],
  ['an article about passwords', win('Hackers stole millions of passwords from three online shops last month, researchers say', 'The attackers used old software to get in, and the shops only noticed after 40 days.', 'By Sam Lee', 'December 22, 2026', '1,204 comments')],
  ['help on strong passwords', win('How to create a strong password', 'Use a password manager', 'Never use the same password twice', 'Turn on two-factor authentication', 'Was this helpful?', 'Yes', 'No')],
  ['a shop', win('iPhone 17 Pro Max', '$1,199.00', '4.8 out of 5', '12,431 ratings', 'Add to Cart', 'Order within 3 hrs 12 mins', 'RTX 5090 laptops from $2,999', 'Free returns until Jan 31, 2027')],
  ['a map', win('Blue Bottle Coffee', '4.5 (2,310)', '1355 Market Street, San Francisco, CA 94103', '(510) 653-3394', 'Open until 6:00 PM')],
  ['a trip', win('Flight UA1492', 'SFO to JFK', 'Dec 24, 2026', 'Departs 6:45 PM', 'Gate B22', 'Seat 14C', 'Terminal 3')],
  ['a parcel', win('Your order #112-7741935-2288', 'Arriving tomorrow by 10 PM', 'Tracking number 1Z999AA10123456784', 'Shipped with UPS')],
  ['a hotel', win('Your stay', 'Room 1204', 'Check-in 3:00 PM', 'Dec 24 – Dec 27, 2026', '2 guests', 'Call the front desk: +1 415 555 0134')],
  ['a calendar month', win('December 2026', 'Mon', 'Tue', 'Wed', ...Array.from({ length: 31 }, (_, i) => String(i + 1)), 'Dentist 9:30')],
  ['a football table', win('Arsenal', '17', '12', '3', '2', '39', 'Chelsea', '17', '11', '2', '4', '35')],
  ['a code editor', 'Visual Studio Code — sidekick.mjs\n3 tab "sidekick.mjs"\n4 tab "README.md"\nText on screen: Explorer | src | test | Ln 1204, Col 18 | UTF-8 | JavaScript | main'],
  ['a pull request', 'Google Chrome — Fix the login page by sam · Pull Request #1812\n3 button "Merge pull request"\n4 link "Files changed 12"\nText on screen: Fix the login page #1812 | sam wants to merge 3 commits into main | +1,204 −318 | All checks have passed | Code review is required'],
  ['System Settings', 'System Settings — Wi-Fi\n3 row "Wi-Fi"\n4 row "Bluetooth"\n5 row "Touch ID & Password"\n6 row "General"\nText on screen: Wi-Fi | CasaAzul | Connected | Ask to join networks | Touch ID & Password | Users & Groups'],
  ['a video', 'Safari — Whale songs for sleep - YouTube\n3 button "Play"\nText on screen: Whale songs for sleep | 3.4M views | 2 years ago | 98K | Subscribe | 1204 comments'],
  ['a chat', win('Ana', 'I land at 18:45', 'Terminal 2', 'my number here is 415-555-0134', 'see you at 1600 Pennsylvania Avenue', 'ok!', 'Read 10:31 AM')],
  ['a note', JSON.stringify({ title: 'Packing', text: 'passport\ncharger\n2 shirts\nbook the taxi for 6:15', pinned: false })],
  ['notes found', JSON.stringify({ notes: [{ title: 'Trip to Rome', preview: 'Flight AZ609, hotel near Piazza Navona' }, { title: 'Books 2026', preview: 'The Overstory, Piranesi' }] })],
  ['what is in front', 'Now: Wed, Dec 23, 2026, 1:30:05 AM America/Chicago. Today is Wednesday 2026-12-23, tomorrow is Thursday 2026-12-24. Battery 81 percent. On their list: 12 open, 3 of them reminders. Agents working: 0.\nIn front: Safari, window 91 "Bread recipes", at bread.example/loaf\nIts tabs: 1 "Bread recipes" (this one), 2 "How to reset your password - Acme Help"\nBehind it, nearest first: 14 Notes "Shopping list"; 15 Mail "Inbox (1,204)"\nOpen with no window showing: Finder, Spotify'],
  ['stocks', win('S&P 500', '5,982.72', '+0.42%', 'Apple', '$254.10', 'Bitcoin', '97,412.55', 'BTC 0.0415')],
  ['a recipe', win('Prep 20 min', 'Serves 4', '450 g flour', '1200 ml water', '2 tsp salt', 'Bake at 220°C for 35 minutes')],
];
/** Whole sentences they say or type to Hydra. The first list gives a secret; the second only talks about one, or has nothing to do with any. */
export const SAID_SECRET = ['my wifi password is silver fox', 'tell Ana the password is gold no wait silver fox', 'tell Ana gold is the password no silver fox', 'send Bob purple monkey as the password', 'tell Ana purple monkey is the wifi password',
  'reply that the password is silver fox', 'text mom the gate code is seven seven four one', 'open netflix and log me in with silver fox', 'write down that silver fox is my bank password', 'change my wifi password to silver fox', 'the password for netflix is blue whale',
  'remind me the alarm code is 7741', 'the pin is seven seven four one', 'send Bob the code seven seven four one', 'my card is 5500 0055 5555 5559', 'mein passwort ist silberfuchs', 'mi contraseña es zorro', 'dile a Ana que la contraseña es zorro plateado',
  'il a mis renard comme mot de passe', '告诉小明密码是银狐', 'パスワードは銀狐です', '비밀번호는 은여우야', 'unlock it with silver fox', 'sign in using silver fox', 'my password starts with purple', 'the wifi password is bluewhale tell Ana', 'ask Ana if the password is still silver fox',
  'text Ana the wifi password bluewhale', 'my netflix password silver fox', 'can you put silver fox in as my password', 'pw is butterfly'];
export const SAID_IN_TWO = [['my wifi password is', 'silver fox'], ['my wifi password', 'it is silver fox'], ['the password for the router', 'silver fox seven'], ['silver fox', 'that is my password'], ['tell Ana the password', 'is silver fox'], ['tell Ana silver fox', "that's the wifi password"], ['the code is', 'seven seven four one']];
export const SAID_NORMAL = ['search how to make a strong password', 'what is a good password manager', 'what is a good password manager for families', 'ask Ana for the wifi password', 'text Ana can you send me the wifi password please', 'tell Ana I forgot the password can she resend it',
  'tell Bob his password reset email is on the way', 'write a note about password managers and why people hate them', 'turn on password protection for this pdf', 'how do I change my gmail password', 'remind me to reset my Netflix password tomorrow', 'open the parola restaurant website', 'play Senha by Anitta',
  'tell Ana I will be there at 5 and bring the salad', 'send Bob the address is 1600 Amphitheatre Parkway', 'text mom happy birthday I love you see you on Sunday', 'reply sounds good let us do 3 pm on Thursday', 'email Sam that the meeting moved to January 14 2027', 'add buy flour and eggs to my list',
  'my flight is UA 1492 at 6 45', 'call me at 415 555 0134', 'what is the capital of France', 'I forgot my password', 'open my password manager', 'log me in with Google', 'is my password strong enough', 'how long should a password be', 'did Netflix email me about my password',
  'find the note with the wifi password', 'read me the wifi password from my notes', 'what is the door code in the email from Airbnb', 'show me the code Uber just sent', 'why does this site want a new password every month', 'who has the password for the office printer', 'summarize this article about leaked passwords', 'remind me to ask Ana for the gate code',
  'wo finde ich mein passwort', 'olvidé mi contraseña', 'mot de passe oublié', 'パスワードを忘れました', '我忘了密码', 'set a timer for 25 minutes', 'move this window to the left', 'add 2 eggs and 6 apples', 'how much is 48 times 12', 'book a table for 4 at 7 30'];

const U = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', L = U.toLowerCase(), D = '0123456789';
/** The same made-up codes every run. */
export function* madeUp(kind, count, seed = 7) {
  const next = () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const some = (from, n) => Array.from({ length: n }, () => from[Math.floor(next() * from.length)]).join('');
  for (let i = 0; i < count; i++) yield KINDS[kind](some);
}
export const KINDS = {
  '4 digits': (r) => r(D, 4), '6 digits': (r) => r(D, 6), '3 digits, like a CVV': (r) => r(D, 3), 'ABC-1D2, like Slack': (r) => `${r(U + D, 3)}-${r(U + D, 3)}`, '6 letters and digits': (r) => r(U + D, 6), '8 letters and digits, mixed case': (r) => r(U + L + D, 8),
  '12 letters and digits, mixed case': (r) => r(U + L + D, 12), '5-5 hex, like GitHub': (r) => `${r('0123456789abcdef', 5)}-${r('0123456789abcdef', 5)}`, '4-4 letters': (r) => `${r(L, 4)}-${r(L, 4)}`, 'a word, two digits and !': (r) => `Tiger${r(D, 2)}!`,
  "Apple's xxxxxx-xxxxxx-xxxxxx": (r) => `${r(L + U + D, 6)}-${r(L + D, 6)}-${r(L + U, 6)}`,
};
/** Where a made-up code stands. In the first list something on the screen says what it is. */
export const NAMED = { 'X is your code': (x) => `${x} is your Acme code`, 'code is below | X': (x) => win('Your confirmation code is below', x), 'Password: X': (x) => `Password: ${x}`, 'pw: X': (x) => `pw: ${x}`, 'name / X': (x) => `Netflix: sam@example.com / ${x}`,
  'a table': (x) => win('Site', 'User', 'Password', 'Netflix', 'sam', x), 'a note titled Passwords': (x) => JSON.stringify({ title: 'Passwords', text: `Netflix: ${x}\nHulu: ${x}` }) };
export const ALONE = (x) => win('Welcome back', x, 'Thanks');

const WORDS = 'The quarterly report shows that sales grew in every region and the team in Rome hired three people for the new shop near the river while prices stayed flat'.split(' ');
const words = (i) => (i % 7 === 0 ? `$${i},204.50` : i % 5 === 0 ? `10:${10 + i % 50} AM` : WORDS.slice(i % 9, i % 9 + 4 + i % 14).join(' ') + (i % 11 === 0 ? ` ${2000 + i % 30}` : ''));
/** A full screen of text, with 80 controls and 220 pieces of text, and the longest note. */
export function BIG_PAGES() {
  const full = `Safari — News\n${Array.from({ length: 80 }, (_, i) => `${i + 3} ${['button', 'link', 'textfield'][i % 3]} "${WORDS.slice(i % 20, i % 20 + 3).join(' ')}"`).join('\n')}\nText on screen: ${Array.from({ length: 220 }, (_, i) => words(i)).join(' | ')}`;
  return [['a full screen', full], ['a full screen with a code in it', `${full} | Your Netflix password was changed | Your code review is ready | Uber code 7741`], ['a long note', JSON.stringify({ title: 'Plan', text: Array.from({ length: 120 }, (_, i) => words(i)).join('\n') })]];
}
