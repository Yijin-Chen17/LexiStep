import assert from 'node:assert/strict';

// Run only with a fresh temporary profile. This exercises the packaged
// Electron runtime and its SQLite implementation, not the developer's Node.
export async function verifyApp(contents, origin) {
  assert.equal((await fetch(origin + '/api/auth/me')).status, 403);
  await contents.executeJavaScript(`(async () => {
    const wait = async selector => {
      for (let i = 0; i < 150; i++) {
        const element = document.querySelector(selector);
        if (element) return element;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw Error('Missing ' + selector + ' ' + document.body.innerText.slice(-160));
    };
    if (typeof require !== 'undefined' || !window.isSecureContext) throw Error('Insecure renderer');
    await wait('#home-calendar');
    if (!(await (await fetch('/gre-words1300.csv')).text()).includes('acclivity')) throw Error('Missing CSV');
    if (!(await import('/vendor/pdfjs/build/pdf.mjs')).getDocument) throw Error('Missing PDF module');
    if (!(await fetch('/vendor/pdfjs/build/pdf.worker.mjs')).ok) throw Error('Missing PDF worker');
    (await wait('[data-page=exams]')).click();
    await wait('#gre-full-demo');
    (await wait('.exam-navigation a[href="#ielts"]')).click();
    await wait('.exam-navigation a[href="#ielts/listening"]');
    (await wait('#gre-demo')).click();
    await wait('#gre-start-form');
    const response = await fetch('/api/auth/register', {method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({username:'DesktopTest', password:crypto.randomUUID()})});
    if (!response.ok) throw Error('Registration: ' + response.status + ' ' + await response.text());
    const data = await (await fetch('/api/auth/me')).json();
    if (data.user?.username !== 'DesktopTest') throw Error('Session cookie missing');
  })()`);
}
