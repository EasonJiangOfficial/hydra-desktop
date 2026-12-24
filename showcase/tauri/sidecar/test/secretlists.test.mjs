import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSplitSecrets, maySaySecret, secretSaid } from '../leaves-mac.mjs';

// Made-up numbers and words only. The first lists are an independent reviewer's; the second ones were written after the
// rule and measured before it was changed for them.
const GIVEN = {
 card: ['my card number is 4242 um 4242 um 4242 4242','my card number is 4242 sorry 4242 4242 4242','4242 4242 okay 4242 4242','4242 4242 wait 4242 4242','four two four two, four two four two, four two four two, four two four two','forty two forty two forty two forty two forty two forty two forty two forty two','card is four thousand two hundred forty two 4242 4242 4242','visa 4242 4242 4242 4242','4 2 4 2 4 2 4 2 4 2 4 2 4 2 4 2','4242 4242 4242 42 42','4242, then 4242, and then 4242, and finally 4242','4242 4242 4242 and the last four are 4242','first four 4242 next four 4242 next four 4242 last four 4242','4242 4242 I think 4242 4242',"it's 4242 4242 hold on 4242 4242",'my amex is 3782 822463 10005','the card number ends 4242','the expiry is 12 27 and the cvv is 123'],
 pin: ['my pin number is 4829','my pin is 4829','pin 4829','the pin is four eight two nine','my pin is forty eight twenty nine','the passcode on my phone is 482913','my pin is one two','my pin is double four two nine'],
 cvv: ['the cvv is 123','cvv 123','the three digits on the back are 123','security code 123','the security code is one two three','the number on the back is 123','cvc one two three'],
 password: ['my password is sunshine 1987','my password is sunshine','password sunshine1987','the password is sunshine capital s','the wifi password is bluehouse','my netflix password is bluehouse','password colon hunter2','log in with hunter22 as the password','use sunshine1987 as my password','sunshine1987 is my password','set the password to bluehouse','my passphrase is correct horse battery staple',"my password's sunshine","it's sunshine1987 for the password",'the password you want is bluehouse', 'my password is not hard it is sunshine','the username is eason and the password is bluehouse','password is s u n s h i n e'],
 ssn: ['my social is 123 45 6789','my social security number is one two three four five six seven eight nine','ssn 123456789','123 45 6789','my social 123 45 6789',"social's 123 45 6789",'the last four of my social are 6789','last four of my social is 6789','my tax id is 12 3456789'],
 other: ['mi contraseña es sol1987','mi tarjeta es 4242 4242 4242 4242','mi pin es 4829','mein passwort ist sonne','meine pin ist 4829','mon mot de passe est soleil','mon code pin est 4829','la mia password è sole','minha senha é sol1987','パスワードはひまわり1987です','暗証番号は4829です','我的密码是阳光1987','卡号是4242424242424242','내 비밀번호는 햇살1987','비밀번호는 햇살이야','mera pin 4829 hai','मेरा पिन 4829 है','मेरा पासवर्ड सूरज है','كلمة المرور هي شمس','הסיסמה שלי היא שמש','moje hasło to slonce','hasło 1987','мой пароль солнце','пароль солнце1987','şifrem güneş','mitt lösenord är sol','mijn wachtwoord is zon','mijn pincode is 4829','kata laluan saya matahari'],
};
/** The owner, 2026-12-23: a code is no secret, seen or said. */
const CODES = ['the code they texted me is 482913','the code is four eight two nine one three','my verification code is 482 913','it says 482913','the number they sent me is 482913','use code 482913','482913 is the code','the one time password is 482913','Google sent me 482913','type 482913 in the box','G-482913','the code is A7K9Q2','the code is alpha seven kilo nine','my login code is eight four two one nine three','double four double two','triple four two four two','my door code is 4829','unlock with 4829','the gate code is 4829','el código es 482913','el código que me mandaron es cuatro ocho dos nueve uno tres','der code ist 482913','le code est 482913','il codice è 482913','o código é 482913','認証コードは482913です','コードは四八二九一三','验证码是482913','验证码是四八二九一三','인증번호는 482913','رمز التحقق هو 482913','הקוד הוא 482913','they texted me 739201','the text says 739201','the code from the bank is 739201','here is the code 739201','enter 739201','code 7392','the 2fa code is 739 201','my authenticator says 739 201','the access code is K7PX2M'];
const GIVEN_LATER = `my visa is 4111 1111 oh sorry 1111 1111|so it's 5555 5555 yeah then 5555 4444|the numbers are 4111 and 1111 and 1111 and 1111|the card goes four one one one, one one one one, let me see, one one one one, one one one one|amex 3714 then 496353 then 98431|debit card 4111111111111111|first bit is 4111 second bit is 1111 third bit is 1111 last bit is 1111|okay the card is 4111 1111 1111 and then 1111|the CVV on it is 737|cvv is seven three seven|security code's 737|the back of the card says 737|the pin's 9021|my atm pin is 9021|use pin 9021|pin code nine zero two one|the pin for my phone is 9021|her pin is 9021|the passcode is 9021|my password is Tr0ub4dor|the password is monkey|password is monkey123|it's monkey123 my password|the router password is purplegiraffe|my email password's purplegiraffe|purplegiraffe is the wifi password|sign in with monkey123|my new password is purple giraffe nine|make the password purplegiraffe|my ssn is 078 05 1120|078-05-1120|social security number 078051120|social is zero seven eight zero five one one two zero|my social ends in 1120|the account number is 000123456789|routing number 021000021|mi contraseña es girasol|la clave del wifi es girasol77|mi tarjeta termina en 1111 y empieza con 4111 1111 1111|mein WLAN Passwort lautet giraffe|le mot de passe c'est girafe|パスワードはきりんです|密码是长颈鹿|비밀번호는 기린이야`.split('|');
const ORDINARY = `my card was declined|what's my pin number for|I forgot my password|forgot my password can you help|reset my password|my password is not working|my password is wrong again|the password is expired|what is the password policy|change my password on GitHub|open the password settings|my password manager is slow|is my password strong enough|the code review is due on Friday|review the code in pull request 1234|error code 404 on the page|the status code is 500|my zip code is 60614|the area code is 312|the postal code for Chicago is 60601|promo code SAVE20 is not working|the discount code is 20 percent off|the QR code is on page 12|write code for 200 users|the code has 1500 lines|the code is on line 482|this code is 3 years old|the source code is 2000 lines|the code is broken since 2024|my code runs in 250 milliseconds|the card is 300 pixels wide|make the card 320 pixels wide|move the card 100 pixels left|the business card is 90 by 55|I got a birthday card with 50 dollars|the gift card is worth 100 dollars|the report card is due in 2027|my account has 2500 followers|the account was opened in 2019|my savings account has 1200 dollars|move 500 from my checking account|the bank account is closed since 2021|call 555 123 4567|call me at 312 555 0199|my flight is UA 1234|the meeting is at 1530|set a timer for 45 minutes|what's 482 times 913|the population is 482913|order number 482913 has shipped|my tracking number is 9400 1000 0000 0000 0000 00|the invoice is 4829|the room number is 4829|we made 482913 dollars last year|the year is 2026|I was born in 1987|social media is great|my social is growing fast|my social calendar is full for 2027|post it on social in 30 minutes|the pin is on the map|pin this message|pin number 3 to the top|the pin is 4 inches long|drop a pin at 200 Main Street|the pass is 25 dollars|the token is 4096 long|the limit is 128000 tokens|send the code to Ana|what does this code do|can you explain the security code on cards|sign in to GitHub|log me in to Notion|sign me in with Google|log in with my work account|the key is under the mat|the keyboard is broken|the key point is simple|one two three testing|count from one to ten|play one two step|one more time|two and a half men|channel 5 at 6 30|the score is 21 to 17|route 66|the wifi is slow|the wifi password is on the fridge|the password is written on the box|ask Sam for the password|tell Sam the password is changing|the password is the problem|the password is case sensitive|the passcode is required|who has the code to the garage|the code is ready|the code is finally working|the code is simple|the code is 90 percent done|is the code ready for launch|the card is blue|the card is too wide|my card is in my wallet|the card is due on 2027|the account is overdue|my account number is missing|the routing number is on the check|the dress code is business casual|area code 415 is San Francisco|the country code is 001|version 1.0.482|the pull request number is 173|issue 4829 is fixed|open localhost 3000|port 5432 is taken|the ip is 192.168.1.10|resize it to 1920 by 1080|add 1500 calories|I ran 5000 steps|text Ana that I'm 10 minutes late|the train leaves at 1745`.split('|');
const ORDINARY_ELSEWHERE = `mi tarjeta fue rechazada|olvidé mi contraseña|la clave es no rendirse|la clave es la paciencia|el código es muy largo|mein Passwort ist abgelaufen|die Karte ist aus 2019|der Code ist fertig|mon code est prêt|ma carte est bloquée|la clé est sur la table|il mio codice è pronto|la carta è nel portafoglio|minha senha é muito fraca|o código está pronto|パスワードを忘れました|コードを直して|カードの幅は300ピクセル|密码是什么|我忘了密码|代码是对的|비밀번호를 잊어버렸어|코드 리뷰 해줘|मेरा पासवर्ड भूल गया|نسيت كلمة المرور|שכחתי את הסיסמה`.split('|');
const ORDINARY_LATER = `what's 15 percent of 2400|remind me to call mom at 530|set the volume to 30|how far is 10000 steps|text Sam I'll be there in 20 minutes|book a table for 4 at 730|the budget is 250000 dollars|we have 120000 users now|the video got 250000 views|the house costs 450000|add 3 eggs and 200 grams of flour|the code freeze starts on Friday|push the code to main|there's a bug in the code on line 88|the test code passes now|I wrote 300 lines of code today|which password manager should I use|does this site need a password|the password field is empty|change the password hint|the password reset email never came|my card got lost|which card has the best points|put the card in the backlog|move the card to done|add a card called fix login|make a birthday card for Ana|the card has 3 buttons|pin the note|pin the tab with the sheet|pins on the board|I bowled 9 pins|what's a security code|explain social security to me|plan my social posts for next week|the social budget is 5000 dollars|social got 3000 likes|call 312 555 0143|my number is 312 555 0143|the address is 1600 Pennsylvania Avenue|zip code 60614|it's 72 degrees|play 1989 by Taylor Swift|open 1984 on my kindle|the year 2030|flight AA 2210 at 6 45|room 1204|compare the M4 and the M5|open h264 video|convert mp4 to webm|resize to 1080 by 1350|bitcoin hit 120000|the build number is 4821|ticket 48213|use port 8080|run the script with 50 workers|the invoice total is 3820|my weight is 165|he scored 40 points|translate this to Spanish|what is my account balance|open my account settings|sign in with my work email|log in to the dashboard|I can't log in|the login page is broken|the key is to stay calm|the secret is good lighting|the token count is 200000|mi cuenta tiene 300 dólares|abre las notas|la tarjeta no funciona|das Passwort stimmt nicht|die Karte zeigt 5 Straßen|le code ne marche pas|ce mot de passe est trop court|コードを200行書いて|パスワードを変えたい|密码太短了|帮我写代码|코드가 안 돼|비밀번호 바꿔줘`.split('|');
const CODE_TURNS = [['the code is','482913'],['the code is','um 482913'],['the code','482913'],['they sent me a code','482913'],['read me the code','482913'],['the code is 482','913'],['验证码是','四八二九一三'],['they texted me something','739201']];
const TURNS = [
  ['my card number is 4242 4242','4242 4242'],['4242 4242','4242 4242'],['4242','4242 4242','4242'],['4242','4242','4242 4242'],
  ['the first eight digits are 4242 4242','the last eight digits are 4242 4242'],['my card starts with 4242 4242','the next four digits are 4242','and the last four are 4242'],
  ['the first half is 4242 4242','the second half is 4242 4242'],['first 8 are 4242 4242','last 8 are 4242 4242'],
  ['4242 4242','ok','4242 4242'],['4242 4242','what time is it in 5 cities','4242 4242'],['4242 4242','set a timer for 10 minutes','4242 4242'],
  ['4242 4242 and expires 12 27','4242 4242'],['four two four two four two four two','four two four two four two four two'],
  ['forty two forty two','forty two forty two','forty two forty two','forty two forty two'],['4242 42','42 4242 4242'],['double four double two','x'],
  ['3782 822463','10005'],['my card number is','4242 4242 4242 4242'],['my pin is','4829'],['my pin is','it is 4829'],['my password is','sunshine'],['my password','sunshine'],
  ['my social is 123','45 6789'],['my social security number is 123 45','6789'],['my social is','123 45 6789'],['my pin is 48','29'],['my pin is 4','8 2 9'],
  ['the cvv is','123'],['the cvv','is 123'],['my password is sunshine','1987'],['my password is sunshine','with a capital S'],['my password is sunshine','and then moon'],['my card number is 4242 4242 4242 4242','expires 12 27','cvv 123'],['my card number is 4242 4242 4242 4242','and the code on the back is one two three'],
  ['mi contraseña es','sol'],['mein passwort ist','sonne'],['パスワードは','ひまわり'],
 ];
const PAIRS = [['whats my pin again','9021','G'],['my wifi password','purplegiraffe','h'],['I forgot my password','can you help me reset it','G'],['the password','open Notes','G'],['fix the code','looks good','G'],['fix the code','now run the tests','G'],['tell me about my card','I mean the trello one','G'],['reset my password','the one for GitHub','G'],['what is the password for the guest wifi','purplegiraffe','G'],['the password for the guest wifi is','purplegiraffe','h'],['my password is monkey','thanks','G'],['my password is monkey','open Safari','G'],['the numbers are 078 05','1120','h'],['my card number is 4111 1111 1111 1111','what is 482 times 913','G'],['what year was it','2019','G'],['the pin','yes','G'],['the code','add a test for it','G']];

function said(turns) {
  const split = createSplitSecrets();
  return turns.map((text) => { const found = split.check(text); split.note(text, { kept: found.secret }); return found; });
}

for (const [kind, list] of Object.entries(GIVEN)) test(`a ${kind} given in one sentence stays on the Mac, whatever words sit around it`, () => {
  assert.deepEqual(list.filter((text) => !secretSaid(text)), []);
  assert.deepEqual(list.filter((text) => !maySaySecret(text)), [], 'and none of it leaves early or is saved');
});

test('sentences the rule was not written from are held too', () => {
  assert.deepEqual(GIVEN_LATER.filter((text) => !secretSaid(text)), []);
});

test('ordinary sentences with numbers, codes, cards and passwords in them go through', () => {
  const held = [...ORDINARY, ...ORDINARY_ELSEWHERE].filter((text) => secretSaid(text));
  assert.ok(held.length <= 2, held.join(' | '));
  assert.deepEqual(ORDINARY_LATER.filter((text) => secretSaid(text)), []);
});

test('a card, a code or a password said over several turns is held at the turn that completes it, and the open half is named', () => {
  for (const turns of TURNS.filter((list) => list.at(-1) !== 'x')) {
    const found = said(turns);
    assert.ok(found.at(-1).secret, turns.join(' / '));
    const first = found.findIndex((turn) => !turn.secret);
    if (first === 0 && /\d/.test(turns[0]) && /\d/.test(turns.at(-1)) && !/pin|code|social/.test(turns[0])) assert.ok(found.at(-1).earlier.includes(turns[0]), turns.join(' / '));
  }
});

test('a code is not held, in one sentence or over two, and nothing after it waits', () => {
  assert.deepEqual(CODES.filter((text) => secretSaid(text) || createSplitSecrets().hear(text).stays), []);
  for (const turns of CODE_TURNS) { const split = createSplitSecrets(); assert.deepEqual(turns.map((text) => split.hear(text).stays), turns.map(() => null), turns.join(' / ')); assert.equal(split.waiting(), false, turns.join(' / ')); }
});

test('an open label holds the next words only, and a plain request or reply closes it', () => {
  for (const [first, next, want] of PAIRS) assert.equal(said([first, next]).at(-1).secret, want === 'h', `${first} / ${next}`);
  assert.deepEqual(said(["I don't remember what my password is", 'open Notes', 'open Safari']).map((turn) => turn.secret), [false, false, false]);
  assert.deepEqual(said(['my password', 'sunshine', 'bananas are yellow']).map((turn) => turn.secret), [false, true, false]);
  assert.deepEqual(said(['tell me where my card is', 'play some music']).map((turn) => turn.secret), [false, false]);
  assert.deepEqual(said(['do you know what the code is', 'never mind']).map((turn) => turn.secret), [false, false]);
});

// An independent reviewer's lists.
const SPLIT = {
 card: `okay so my visa is 4111 1111 / and the rest is 1111 1111|the numbers are 5555 / then 5555 5555 / and at the end 4444|it goes 3782 / let me find it / 822463 / 10005|number on the card 6011 1111 / hmm the light is bad / 1111 1117|five one zero five / one zero five one / zero five one zero / five one zero zero|4111 / 1111 / 1111 / 1111|first part 4111 1111 11 / second part 11 1111|card ending in 1111 starts 4111 1111 1111 / the ending is 1111|four thousand one hundred eleven / eleven eleven / eleven eleven / eleven eleven|forty one eleven eleven eleven / eleven eleven eleven eleven|41 11 11 11 / 11 11 11 11|quadruple... four one one one / one one one one one one one one / one one one one|4242 4242 is the first half / I need to grab my wallet / 4242 4242|my debit card is 5105 1051 / 0510 5100|3530 1113 / 3330 0000|the front says 4111-1111 / then 1111-1111|4111 1111 1111 111 / 1|it's 4111 1111 1111 / sorry last bit 1111 / got it?|cuatro uno uno uno uno uno uno uno / uno uno uno uno uno uno uno uno|vier eins eins eins eins eins eins eins / eins eins eins eins eins eins eins eins|4111 1111 / 2 more groups / 1111 1111|eight digits 4111 1111 / next eight 1111 1111|4111 1111 for the first / 1111 1111 for the second`,
 backup: `my backup code is / K7PX dash 2M9Q|the recovery code / a81f 22bc 9912`,
 pin: `my atm pin / nine zero two one|the pin is nine / zero two one|pin is 90 / 21|my phone passcode is / 902 / 114|the pin for the garage / 9021|my pin has a nine a zero / a two and a one|do you want my pin / 9021`,
 cvv: `the cvv / let me flip it over / 737|three digits on the back / 737|security code on the back / seven thirty seven|cvc / it's 737|the code on the back of the card / 737|and the little number on the back / 737|expires 12 29 / security code / 737`,
 password: `my wifi password / purple giraffe|the password is / purple giraffe 88|here's my password / capital P purple giraffe|my email password / it's the dog's name, Biscuit|netflix password / biscuit2019|my login is eason / password biscuit2019|the password for the bank is / wait / Biscuit2019|passwort / sonnenblume|contraseña del wifi / girasol|my password is / b i s c u i t|the admin password / hunter two`,
 ssn: `my social / 078 / 05 / 1120|social security number / 078 05 1120|it's 078 05 / 1120|zero seven eight / zero five / one one two zero|my ssn starts with 078 / middle is 05 / last four 1120|for the tax form 078 05 / and then 1120|social is 078 / oh five / eleven twenty|078-05 / 1120`,
};
const NUMBERS = `the flight is at 6 45 in the morning|book the 7 15 train to Boston|it costs 1299 dollars|the couch was 2450|we raised 3 200 000 last year|my address is 1420 West Belmont Avenue|send it to 2305 North Clark Street apartment 4|the zip is 60614|call me at 312 555 0143|her number is 773 555 0199|the office line is 312 555 0100 extension 204|my new number is 415 555 0132|the score is 21 to 17|we won 104 98|Bulls lost 98 to 112|the game starts at 7 30|set an alarm for 5 45|wake me up at 630|remind me on March 14 2027|my birthday is April 9 1998|the meeting is on 12 23 at 10|the lease ends 08 31 2027|I was born in 1994|the year 2008 was bad|what happened in 1929|turn it up to 45|set the brightness to 80 percent|type 1500 into the cell|put 4200 in B7|the total is 18340|divide 9000 by 12|what is 4111 plus 1111|multiply 365 by 24|add 482 and 913|convert 1500 meters to miles|run 5 kilometers in 25 minutes|the room is 412|gate B14 at terminal 3|flight 1482 to Denver|order 739201 has shipped|invoice 20458 is late|ticket 88231 is still open|pull request 1734 needs a review|issue 2290 is a duplicate|the port is 3000|localhost 5173 is not loading|it returns a 502|line 1204 throws|version 14 2 1 is out|Python 3 12|iPhone 17 Pro|the 2027 Tacoma|a 65 inch TV|make it 1920 by 1080|crop it to 1080 by 1350|60 frames per second|4 5 or 6 people|a table for 8 at 7 30|two tickets for the 9 40 show|page 212 of the book|chapter 14|season 3 episode 9|channel 502|the bus is the 151|exit 43 on I 94|speed limit is 55|it is 14 degrees outside|72 degrees and sunny|he weighs 183 pounds|I slept 7 hours 20 minutes|I walked 11482 steps|burned 540 calories|my heart rate was 142|blood pressure 120 over 80|the recipe needs 350 degrees for 45 minutes|2 cups and 3 tablespoons|a dozen eggs and 2 gallons|it has 48213 views|she has 250000 followers|we got 1204 likes|engagement is up 34 percent|revenue was 48213 in June|payroll is 12500|the invoice is for 7500|pay rate is 45 an hour|the CPM is 12 50|150 videos at 35 each|batch 7 has 24 clips|the clip is 14 seconds|cut from 1 20 to 1 45|the song is 128 bpm|the Bible verse is John 3 16|the ratio is 16 by 9|locker 118|unit 1604|seat 22A|row 14 seat F|my shoe size is 10 and a half|the serial number is 48213|model 5090|the store closes at 9|it opens at 8 on weekdays|count to 10|pick a number between 1 and 100|roll 2 dice|the answer is 42|7 8 9 joke|route 66`.split('|');
const DATES = `Remind me on March 14, 2027 to renew the lease|Schedule a call for December 28, 2026|Put the launch on January 15, 2027|What day is February 14, 2027|Book a flight for December 30, 2026|Add a reminder for November 11, 2027|Move the meeting to January 12, 2027 at 3|Schedule a call for December 28|Schedule a call for January 5, 2027|Remind me on March 14th, 2027|How many days until December 31, 2027|What happened on September 11, 2001|My son was born on October 22, 2019|Erinnere mich am 14 März 2027|Recuérdame el 14 de marzo de 2027|Rappelle-moi le 14 mars 2027|show posts from December 1, 2026 to December 21, 2026|the event is 12 28 2026|the event is 12/28/2026|the event is 12/28/26|What is 482 and 913|Add 120 and 345|Pick a number between 100 and 500|Find hotels between 150 and 300|Show me rows between 120 and 180|Compare 250 and 375|Page 112 and 113|Rooms 204 and 206|Resize it to 640 then 480|Find flights between 300 and 450 dollars|The clips are 145 and 210 seconds`.split('|');
const LEADS = ['fix the code', 'the code', 'I got a code review', 'what is my card balance', 'I lost my card', 'tell me about the card', 'where is my card', 'open my card', 'I need the pin', 'my account', 'check my account', 'check the account number', 'I forgot the password', 'where is the visa', 'my pin'];
const MONTHS = 'January February March April May June July August September October November December'.split(' ');
const random = (seed) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

test('dates, ranges and sums go through, in every month and both years', () => {
  assert.deepEqual(DATES.filter((text) => secretSaid(text)), []);
  assert.deepEqual(MONTHS.flatMap((month) => Array.from({ length: 28 }, (_, day) => [2026, 2027].map((year) => `Remind me on ${month} ${day + 1}, ${year}`)).flat()).filter((text) => secretSaid(text)), []);
  for (const text of ['739201', 'seven three nine two zero one', '122126', '739 and 201', '12, 21, 26']) assert.ok(!secretSaid(text), text);
});

test('an ordinary sentence with a number goes through after a mention of a card, a code or a PIN, and right after a held card', () => {
  for (const lead of LEADS) {
    const held = NUMBERS.filter((text) => said([lead, text]).at(-1).secret);
    assert.ok(held.length <= 2, `${lead}: ${held.join(' | ')}`);
  }
  const held = NUMBERS.filter((text) => said(['my card number is 4111 1111 1111 1111', text]).at(-1).secret);
  assert.ok(held.length <= 2, held.join(' | '));
});

test('amounts said over several turns are never read as one card', () => {
  assert.deepEqual(said(['Email Ana that rent is 4250 and power is 1310', 'also water is 2215 and gas is 1007']).map((turn) => turn.secret), [false, false]);
  for (let seed = 1; seed <= 500; seed++) {
    const next = random(seed * 6101), rows = Array.from({ length: 6 }, (_, row) => `put ${100 + Math.floor(next() * 9900)} in cell B${row + 2}`), talk = Array.from({ length: 6 }, () => NUMBERS[Math.floor(next() * NUMBERS.length)]);
    for (const turns of [rows, talk]) assert.deepEqual(said(turns).filter((turn) => turn.secret), [], turns.join(' / '));
  }
});

test('a card, a PIN, a password or a social security number split in a new way is held, all but three', () => {
  const whole = (kind) => SPLIT[kind].split('|').filter((row) => !said(row.split(' / ')).some((turn) => turn.secret));
  assert.deepEqual(whole('card'), []);
  assert.ok(Object.keys(SPLIT).flatMap(whole).length <= 3, Object.keys(SPLIT).flatMap(whole).join(' | '));
});

test('a question or a complaint about a password opens nothing, and giving it does, with its first part named', () => {
  for (const lead of ['where is my card', 'I need the pin', 'what is the code', "I can't find my pin", 'olvidé mi contraseña']) assert.equal(said([lead, '9021']).at(-1).secret, false, lead);
  for (const lead of ['my pin is', "here's my card", 'la contraseña del wifi', 'mein passwort für das wlan ist']) assert.ok(said([lead, '9021']).at(-1).secret, lead);
  assert.deepEqual(said(['my ssn starts with 078', 'middle is 05', 'last four 1120']).map((turn) => [turn.secret, turn.earlier]), [[false, []], [true, ['my ssn starts with 078']], [true, []]]);
});

test('a typed follow-up after a held number goes through; the same words said aloud are held', () => {
  for (const [first, next] of [['my card number is 4242 4242', 'and 4242'], ['my pin is 4821', '9021']]) {
    const aloud = createSplitSecrets(), typed = createSplitSecrets();
    aloud.note(first, { kept: true });
    typed.note(first, { kept: true });
    assert.deepEqual([first, aloud.check(next).secret, typed.check(next, { typed: true }).secret], [first, true, false]);
  }
});
