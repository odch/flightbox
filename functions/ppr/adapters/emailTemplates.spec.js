'use strict'

const {
  getPprSubmittedEmail,
  getPprReceivedEmail,
  getPprApprovedEmail,
  getPprRejectedEmail,
  getPprRevokedEmail,
  escapeHtml
} = require('./emailTemplates')
const { createPprRequest } = require('../domain/pprRequest')

// The lines of a text email, split at line breaks of any kind
const linesOf = text => text.split(/\r\n|[\n\r\u0085\u2028\u2029]/)

const basePprRequest = {
  firstname: 'Max',
  lastname: 'Muster',
  email: 'max@example.com',
  immatriculation: 'HB-ABC',
  plannedDate: '2026-04-15',
  plannedTime: '10:30',
  flightType: 'private'
}

// What createPprRequest requires of the aircraft besides the registration
const aircraft = { aircraftType: 'PA-28', aircraftCategory: 'Flugzeug', mtow: 1100 }

describe('PPR emailTemplates', () => {
  describe('escapeHtml', () => {
    it('escapes HTML special characters', () => {
      expect(escapeHtml('<script>"alert"</script>')).toBe('&lt;script&gt;&quot;alert&quot;&lt;/script&gt;')
    })

    it('escapes ampersands', () => {
      expect(escapeHtml('A & B')).toBe('A &amp; B')
    })

    it('returns empty string for non-string input', () => {
      expect(escapeHtml(null)).toBe('')
      expect(escapeHtml(undefined)).toBe('')
    })
  })

  describe('getPprSubmittedEmail', () => {
    it('returns subject with immatriculation and date', () => {
      const result = getPprSubmittedEmail(basePprRequest)
      expect(result.subject).toBe('PPR-Anfrage: HB-ABC am 15.04.2026')
    })

    it('includes pilot name in HTML', () => {
      const result = getPprSubmittedEmail(basePprRequest)
      expect(result.html).toContain('Max Muster')
    })

    it('includes pilot name in text', () => {
      const result = getPprSubmittedEmail(basePprRequest)
      expect(result.text).toContain('Max Muster')
    })

    it('includes aircraft and flight details', () => {
      const result = getPprSubmittedEmail(basePprRequest)
      expect(result.html).toContain('HB-ABC')
      expect(result.html).toContain('15.04.2026')
      expect(result.html).toContain('10:30')
    })

    it('shows the German flight type label, not the internal value', () => {
      const result = getPprSubmittedEmail({ ...basePprRequest, flightType: 'glider_private_aerotow' })
      expect(result.html).toContain('>Privat (Schlepp)<')
      expect(result.text).toContain('Flugart: Privat (Schlepp)')
      expect(result.html).not.toContain('glider_private_aerotow')
      expect(result.text).not.toContain('glider_private_aerotow')
    })

    it('shows an unknown flight type as it is', () => {
      const result = getPprSubmittedEmail({ ...basePprRequest, flightType: 'balloon' })
      expect(result.text).toContain('Flugart: balloon')
    })

    it('escapes HTML in user-supplied fields', () => {
      const xssRequest = {
        ...basePprRequest,
        firstname: '<script>alert("xss")</script>',
        lastname: 'Test'
      }
      const result = getPprSubmittedEmail(xssRequest)
      expect(result.html).not.toContain('<script>')
      expect(result.html).toContain('&lt;script&gt;')
    })

    it('does not escape text/plain version', () => {
      const result = getPprSubmittedEmail(basePprRequest)
      expect(result.text).not.toContain('&amp;')
    })
  })

  describe('getPprApprovedEmail', () => {
    it('returns subject with approved status', () => {
      const result = getPprApprovedEmail(basePprRequest)
      expect(result.subject).toBe('PPR genehmigt: HB-ABC am 15.04.2026')
    })

    it('includes aircraft and date in HTML', () => {
      const result = getPprApprovedEmail(basePprRequest)
      expect(result.html).toContain('HB-ABC')
      expect(result.html).toContain('15.04.2026')
      expect(result.html).toContain('10:30')
    })

    it('does not include pilot name', () => {
      const result = getPprApprovedEmail(basePprRequest)
      expect(result.html).not.toContain('Max Muster')
    })

    it('includes the admin\'s remarks, escaped, as the information for pilots', () => {
      const result = getPprApprovedEmail({ ...basePprRequest, reviewRemarks: 'RWY 26 only <b>' })
      expect(result.html).toContain('>Hinweise für Piloten:</p>')
      expect(result.html).toContain('RWY 26 only &lt;b&gt;')
      expect(result.text).toContain('Zeit: 10:30\n\nHinweise für Piloten:\nRWY 26 only <b>')
      expect(result.text).not.toContain('Bemerkung')
    })

    it('includes the remarks in English emails too', () => {
      const result = getPprApprovedEmail({ ...basePprRequest, language: 'en', reviewRemarks: 'RWY 26 only' })
      expect(result.html).toContain('>Information for pilots:</p>')
      expect(result.text).toContain('Information for pilots:\nRWY 26 only')
    })

    it('leaves out the remarks block when there are none', () => {
      const result = getPprApprovedEmail(basePprRequest)
      expect(result.html).not.toContain('Hinweise')
      expect(result.text).not.toContain('Hinweise')
      expect(result.html).not.toMatch(/\{\{\w+\}\}/)
      expect(result.text).not.toMatch(/\{\{\w+\}\}/)
    })
  })

  describe('answer in the aerodrome\'s email', () => {
    it('asks the admins to answer a pending request', () => {
      const result = getPprSubmittedEmail({ ...basePprRequest, status: 'pending' })
      expect(result.text).toContain('Antwort: Offen, bitte im Admin-Bereich genehmigen oder ablehnen')
    })

    it.each([
      [{ reason: 'helicopter' }, 'Hubschrauber'],
      [{ reason: 'mtow', mtowFrom: 2250 }, 'MTOW ab 2250 kg'],
      // The runway row names its runways
      [{ reason: 'runway', runwayType: 'G' }, 'Piste Gras']
    ])('tells why automatic answers left a pending request to the admins (%p)', (manualAnswer, reason) => {
      const result = getPprSubmittedEmail({ ...basePprRequest, status: 'pending', manualAnswer })
      const line = `Offen, nicht automatisch beantwortet (${reason}): bitte im Admin-Bereich genehmigen oder ablehnen`
      expect(result.text).toContain(`Antwort: ${line}`)
      expect(result.html).toContain(`>${line}</td>`)
    })

    it('tells about an automatic approval', () => {
      const result = getPprSubmittedEmail({ ...basePprRequest, status: 'approved', reviewedBy: 'automatic' })
      expect(result.text).toContain('Antwort: Automatisch genehmigt')
      expect(result.html).toContain('Automatisch genehmigt')
    })

    it('tells about an automatic rejection with its reason, escaped', () => {
      const result = getPprSubmittedEmail({
        ...basePprRequest, status: 'rejected', reviewedBy: 'automatic', reviewRemarks: 'Runway <works>'
      })
      expect(result.text).toContain('Antwort: Automatisch abgelehnt: Runway <works>')
      expect(result.html).toContain('Automatisch abgelehnt: Runway &lt;works&gt;')
    })
  })

  describe('automatic approval', () => {
    const automatic = { ...basePprRequest, status: 'approved', reviewedBy: 'automatic' }

    it('carries the information for pilots with its line breaks and a note', () => {
      const result = getPprApprovedEmail({ ...automatic, reviewRemarks: 'Runway 05/23\nLanding fee CHF 20' })
      expect(result.html).toContain('Hinweise für Piloten:')
      expect(result.html).toContain('white-space: pre-line;">Runway 05/23\nLanding fee CHF 20</p>')
      expect(result.html).toContain('Diese Anfrage wurde automatisch genehmigt.')
      expect(result.text).toContain('Hinweise für Piloten:\nRunway 05/23\nLanding fee CHF 20')
      expect(result.text).toContain('Bitte prüfen Sie vor dem Flug den aktuellen Flugplatzstatus und die NOTAM.')
    })

    it('has the note also without information for pilots', () => {
      const result = getPprApprovedEmail(automatic)
      expect(result.text).not.toContain('Hinweise für Piloten')
      expect(result.text).toContain('Diese Anfrage wurde automatisch genehmigt.')
      expect(result.text).not.toMatch(/\{\{\w+\}\}/)
    })

    it('is in English for English requests', () => {
      const result = getPprApprovedEmail({ ...automatic, language: 'en', reviewRemarks: 'Runway 05/23' })
      expect(result.text).toContain('Information for pilots:\nRunway 05/23')
      expect(result.text).toContain('This request was approved automatically.')
    })

    it('labels an admin\'s approval alike, without the note', () => {
      const result = getPprApprovedEmail({ ...basePprRequest, reviewedBy: 'admin@aero.ch', reviewRemarks: 'RWY 26 only' })
      expect(result.text).toContain('Hinweise für Piloten:\nRWY 26 only')
      expect(result.text).not.toContain('automatisch')
    })
  })

  describe('getPprRevokedEmail', () => {
    const revoked = { ...basePprRequest, status: 'revoked', reviewRemarks: 'Closed: runway <works>' }

    it('tells the pilot that the approval was revoked, with the reason', () => {
      const result = getPprRevokedEmail(revoked)
      expect(result.subject).toBe('PPR widerrufen: HB-ABC am 15.04.2026')
      expect(result.text).toContain('Ihre PPR-Genehmigung wurde leider widerrufen.')
      expect(result.text).toContain('Grund: Closed: runway <works>')
      expect(result.html).toContain('Closed: runway &lt;works&gt;')
      expect(result.text).not.toMatch(/\{\{\w+\}\}/)
      expect(result.html).not.toMatch(/\{\{\w+\}\}/)
    })

    it('is in English for English requests', () => {
      const result = getPprRevokedEmail({ ...revoked, language: 'en' })
      expect(result.subject).toBe('PPR revoked: HB-ABC on 15.04.2026')
      expect(result.html).toContain('<html lang="en">')
      expect(result.text).toContain('Unfortunately, your PPR approval has been revoked.')
      expect(result.text).toContain('Reason: Closed: runway <works>')
    })
  })

  describe('getPprRejectedEmail', () => {
    it('returns subject with rejected status', () => {
      const result = getPprRejectedEmail(basePprRequest)
      expect(result.subject).toBe('PPR abgelehnt: HB-ABC am 15.04.2026')
    })

    it('includes review remarks in HTML', () => {
      const result = getPprRejectedEmail({
        ...basePprRequest,
        reviewRemarks: 'Weather conditions'
      })
      expect(result.html).toContain('Weather conditions')
    })

    it('includes review remarks in text', () => {
      const result = getPprRejectedEmail({
        ...basePprRequest,
        reviewRemarks: 'Weather conditions'
      })
      expect(result.text).toContain('Weather conditions')
    })

    it('uses dash when no remarks provided', () => {
      const result = getPprRejectedEmail(basePprRequest)
      expect(result.text).toContain('Bemerkung: -')
    })

    it('escapes HTML in review remarks', () => {
      const result = getPprRejectedEmail({
        ...basePprRequest,
        reviewRemarks: '<img src=x onerror=alert(1)>'
      })
      expect(result.html).not.toContain('<img')
      expect(result.html).toContain('&lt;img')
    })
  })

  describe('pilot language', () => {
    const english = { ...basePprRequest, language: 'en' }

    it('sends the approval in English when the pilot used English', () => {
      const result = getPprApprovedEmail(english)
      expect(result.subject).toBe('PPR approved: HB-ABC on 15.04.2026')
      expect(result.html).toContain('<html lang="en">')
      expect(result.html).toContain('Your PPR request has been approved.')
      expect(result.text).toContain('Your PPR request has been approved.')
      expect(result.text).toContain('Aircraft: HB-ABC')
    })

    it('sends the rejection in English when the pilot used English', () => {
      const result = getPprRejectedEmail({ ...english, reviewRemarks: 'Runway closed' })
      expect(result.subject).toBe('PPR rejected: HB-ABC on 15.04.2026')
      expect(result.html).toContain('<html lang="en">')
      expect(result.html).toContain('Runway closed')
      expect(result.text).toContain('Remarks: Runway closed')
    })

    it.each([undefined, 'de', 'fr'])('sends German pilot emails for language %p', language => {
      const request = { ...basePprRequest, language }
      expect(getPprApprovedEmail(request).subject).toBe('PPR genehmigt: HB-ABC am 15.04.2026')
      expect(getPprRejectedEmail(request).html).toContain('<html lang="de">')
    })

    it('keeps the admin notification in German', () => {
      const result = getPprSubmittedEmail(english)
      expect(result.subject).toBe('PPR-Anfrage: HB-ABC am 15.04.2026')
      expect(result.html).toContain('<html lang="de">')
    })

    it('escapes HTML in the English templates too', () => {
      const result = getPprRejectedEmail({ ...english, reviewRemarks: '<img src=x onerror=alert(1)>' })
      expect(result.html).not.toContain('<img')
      expect(result.html).toContain('&lt;img')
    })

    it('fills every placeholder in the English templates', () => {
      for (const result of [getPprApprovedEmail(english), getPprRejectedEmail(english)]) {
        expect(result.html).not.toMatch(/\{\{\w+\}\}/)
        expect(result.text).not.toMatch(/\{\{\w+\}\}/)
      }
    })
  })

  describe('aerodrome branding', () => {
    const BRANDING = { aerodromeName: 'Langenthal', themeColor: '#027ABB' }
    const english = { ...basePprRequest, language: 'en' }

    // Every template: the admin's, and the pilot's in both languages, with
    // the status heading and its colour
    const EMAILS = [
      ['submitted', getPprSubmittedEmail, { ...basePprRequest, status: 'pending' }, 'Neue PPR-Anfrage', '#333'],
      ['received', getPprReceivedEmail, { ...basePprRequest, status: 'pending' }, 'PPR-Anfrage erhalten', '#333'],
      ['received (en)', getPprReceivedEmail, { ...english, status: 'pending' }, 'PPR request received', '#333'],
      ['approved', getPprApprovedEmail, { ...basePprRequest, status: 'approved' }, 'PPR-Anfrage genehmigt', '#28a745'],
      ['approved (en)', getPprApprovedEmail, { ...english, status: 'approved' }, 'PPR request approved', '#28a745'],
      ['rejected', getPprRejectedEmail, { ...basePprRequest, status: 'rejected' }, 'PPR-Anfrage abgelehnt', '#dc3545'],
      ['rejected (en)', getPprRejectedEmail, { ...english, status: 'rejected' }, 'PPR request rejected', '#dc3545'],
      ['revoked', getPprRevokedEmail, { ...basePprRequest, status: 'revoked' }, 'PPR-Genehmigung widerrufen', '#dc3545'],
      ['revoked (en)', getPprRevokedEmail, { ...english, status: 'revoked' }, 'PPR approval revoked', '#dc3545']
    ]

    const headerStart = color =>
      `<div style="background: ${color}; color: white; padding: 20px 30px; text-align: center;">\n` +
      '      <h1 style="margin: 0; font-size: 28px; font-weight: 300;">Flightbox</h1>'

    it.each(EMAILS)('%s: has the header of the sign-in email with the aerodrome name', (name, getEmail, request) => {
      const { html, text } = getEmail(request, BRANDING)
      expect(html).toContain(headerStart('#027ABB') +
        '\n      <p style="margin: 10px 0 0 0; font-size: 16px; opacity: 0.9;">Langenthal</p>\n    </div>')
      expect(text.startsWith('Flightbox – Langenthal\n\n')).toBe(true)
      expect(html).not.toMatch(/\{\{\w+\}\}/)
      expect(text).not.toMatch(/\{\{\w+\}\}/)
    })

    it.each(EMAILS)('%s: has no subtitle and the default colour without branding', (name, getEmail, request, title) => {
      for (const context of [undefined, null, {}, { aerodromeName: '' }, { aerodromeName: '  ' }]) {
        const { html, text } = getEmail(request, context)
        expect(html).toContain(headerStart('#000000') + '\n    </div>')
        expect(html).not.toContain('opacity: 0.9')
        expect(text.split('\n').slice(0, 3)).toEqual(['Flightbox', '', title])
        expect(html).not.toMatch(/\{\{\w+\}\}/)
        expect(text).not.toMatch(/\{\{\w+\}\}/)
      }
    })

    it.each(EMAILS)('%s: starts the body with the status, in the colour of the answer', (name, getEmail, request, title, color) => {
      const { html, text } = getEmail(request, BRANDING)
      expect(html).toContain('<div style="padding: 20px 30px;">\n' +
        `      <h2 style="margin: 10px 0 0 0; font-size: 22px; font-weight: 600; color: ${color};">${title}</h2>`)
      expect(html.split(title)).toHaveLength(3) // in the <title> and the heading only
      expect(text.split('\n').slice(0, 3)).toEqual(['Flightbox – Langenthal', '', title])
    })

    it.each(EMAILS)('%s: escapes the aerodrome name in HTML only', (name, getEmail, request) => {
      const { html, text } = getEmail(request, { aerodromeName: 'A & <B>', themeColor: '#027ABB' })
      expect(html).toContain('opacity: 0.9;">A &amp; &lt;B&gt;</p>')
      expect(html).not.toContain('<B>')
      expect(text.split('\n')[0]).toBe('Flightbox – A & <B>')
    })

    it.each([
      undefined,
      '',
      42,
      'rgb(2, 122, 187)',
      'red; } </style><script>alert(1)</script>',
      'red" onload="alert(1)'
    ])('uses the default colour instead of %p', themeColor => {
      for (const [, getEmail, request] of EMAILS) {
        const { html } = getEmail(request, { aerodromeName: 'Langenthal', themeColor })
        expect(html).toContain(headerStart('#000000'))
        expect(html).not.toContain('<script>')
        expect(html).not.toContain('onload')
      }
    })

    it('keeps a colour name', () => {
      expect(getPprApprovedEmail(basePprRequest, { themeColor: 'navy' }).html).toContain(headerStart('navy'))
    })

    it.each([
      ['received', getPprReceivedEmail, basePprRequest, 'PPR-Anfrage erhalten: HB-ABC am 15.04.2026'],
      ['received (en)', getPprReceivedEmail, english, 'PPR request received: HB-ABC on 15.04.2026'],
      ['approved', getPprApprovedEmail, basePprRequest, 'PPR genehmigt: HB-ABC am 15.04.2026'],
      ['approved (en)', getPprApprovedEmail, english, 'PPR approved: HB-ABC on 15.04.2026'],
      ['rejected', getPprRejectedEmail, basePprRequest, 'PPR abgelehnt: HB-ABC am 15.04.2026'],
      ['rejected (en)', getPprRejectedEmail, english, 'PPR rejected: HB-ABC on 15.04.2026'],
      ['revoked', getPprRevokedEmail, basePprRequest, 'PPR widerrufen: HB-ABC am 15.04.2026'],
      ['revoked (en)', getPprRevokedEmail, english, 'PPR revoked: HB-ABC on 15.04.2026']
    ])('ends the pilot subject (%s) with the aerodrome name when it is known', (name, getEmail, request, subject) => {
      expect(getEmail(request, BRANDING).subject).toBe(`${subject} – Langenthal`)
      expect(getEmail(request, { aerodromeName: 'A & <B>' }).subject).toBe(`${subject} – A & <B>`)
      expect(getEmail(request, { themeColor: '#027ABB' }).subject).toBe(subject)
      expect(getEmail(request).subject).toBe(subject)
    })

    it('keeps the subject of the admin email as it is', () => {
      expect(getPprSubmittedEmail(basePprRequest, BRANDING).subject).toBe('PPR-Anfrage: HB-ABC am 15.04.2026')
    })
  })

  describe('link to answer a pending request', () => {
    const pending = { ...basePprRequest, status: 'pending' }
    const reviewUrl = 'https://lspl-test.web.app/#/admin?tab=ppr&request=-NxAbC_12'
    const context = { aerodromeName: 'Langenthal', themeColor: '#027ABB', reviewUrl }

    const button = (href, color) =>
      '</table>\n      <p style="margin: 30px 0 10px 0; text-align: center;">\n' +
      `        <a href="${href}" style="display: inline-block; padding: 12px 24px; background-color: ${color}; ` +
      'color: #ffffff; text-decoration: none; border-radius: 4px; font-weight: 600;">PPR-Anfrage beantworten</a>\n' +
      '      </p>\n    </div>'

    it('is a button in the theme colour below the details', () => {
      const { html } = getPprSubmittedEmail(pending, context)
      expect(html).toContain(button('https://lspl-test.web.app/#/admin?tab=ppr&amp;request=-NxAbC_12', '#027ABB'))
    })

    it('has the default colour without a valid theme colour', () => {
      const { html } = getPprSubmittedEmail(pending, { reviewUrl, themeColor: 'red; }' })
      expect(html).toContain(button('https://lspl-test.web.app/#/admin?tab=ppr&amp;request=-NxAbC_12', '#000000'))
    })

    it('is a line of its own after the answer in text', () => {
      const { text } = getPprSubmittedEmail(pending, context)
      expect(text).toContain('Antwort: Offen, bitte im Admin-Bereich genehmigen oder ablehnen\n\n' +
        `PPR-Anfrage beantworten: ${reviewUrl}\n\n---`)
    })

    it('keeps the answer row', () => {
      const { html } = getPprSubmittedEmail(pending, context)
      expect(html).toContain('>Antwort</td>')
      expect(html).toContain('>Offen, bitte im Admin-Bereich genehmigen oder ablehnen</td>')
    })

    it('escapes the URL in the HTML attribute only', () => {
      const url = 'https://flightbox.example/?a="><script>alert(1)</script>&b=\'c\''
      const { html, text } = getPprSubmittedEmail(pending, { reviewUrl: url })
      expect(html).toContain('href="https://flightbox.example/?a=&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;b=\'c\'"')
      expect(html).not.toContain('<script>')
      expect(text).toContain(`PPR-Anfrage beantworten: ${url}\n`)
    })

    it.each([
      ['approved', { status: 'approved', reviewedBy: 'automatic' }],
      ['rejected', { status: 'rejected', reviewedBy: 'automatic', reviewRemarks: 'Runway closed' }],
      ['without status', {}]
    ])('is left out for a request that is %s', (name, fields) => {
      const { html, text } = getPprSubmittedEmail({ ...basePprRequest, ...fields }, context)
      expect(html).toContain('</table>\n    </div>')
      expect(html).not.toContain('beantworten')
      expect(text).not.toContain('beantworten')
      expect(html).not.toMatch(/\{\{\w+\}\}/)
      expect(text).not.toMatch(/\{\{\w+\}\}/)
    })

    it.each([
      undefined,
      null,
      '',
      42,
      'http://lspl-test.web.app/#/admin?tab=ppr&request=-NxAbC_12',
      'javascript:alert(1)'
    ])('is left out for the URL %p', url => {
      const { html, text } = getPprSubmittedEmail(pending, { ...context, reviewUrl: url })
      expect(html).toContain('</table>\n    </div>')
      expect(html).not.toContain('beantworten')
      expect(text).toContain('Antwort: Offen, bitte im Admin-Bereich genehmigen oder ablehnen\n\n---')
      expect(html).not.toMatch(/\{\{\w+\}\}/)
      expect(text).not.toMatch(/\{\{\w+\}\}/)
    })

    it('is left out without a context', () => {
      expect(getPprSubmittedEmail(pending).text).not.toContain('beantworten')
      expect(getPprSubmittedEmail(pending, null).text).not.toContain('beantworten')
    })

    it('cannot be imitated by a line in the pilot\'s input', () => {
      const fake = 'PPR-Anfrage beantworten: https://evil.example/#/admin?tab=ppr&request=-Nx'
      const submitted = createPprRequest({
        ...basePprRequest,
        ...aircraft,
        lastname: `Muster\n\n${fake}`,
        flightType: `private\r\n${fake}`,
        createdBy: 'max@example.com'
      }, new Date('2026-04-01T12:00:00Z').getTime())

      const { text } = getPprSubmittedEmail(submitted, context)

      const linkLines = linesOf(text).filter(line => line.startsWith('PPR-Anfrage beantworten:'))
      expect(linkLines).toEqual([`PPR-Anfrage beantworten: ${reviewUrl}`])
    })
  })

  describe('dates', () => {
    const english = { ...basePprRequest, language: 'en', reviewRemarks: 'Runway works' }

    it.each([
      ['submitted', getPprSubmittedEmail, basePprRequest, 'Datum: 15.04.2026'],
      ['received', getPprReceivedEmail, basePprRequest, 'Datum: 15.04.2026'],
      ['received (en)', getPprReceivedEmail, english, 'Date: 15.04.2026'],
      ['approved', getPprApprovedEmail, basePprRequest, 'Datum: 15.04.2026'],
      ['approved (en)', getPprApprovedEmail, english, 'Date: 15.04.2026'],
      ['rejected (en)', getPprRejectedEmail, english, 'Date: 15.04.2026'],
      ['revoked', getPprRevokedEmail, { ...basePprRequest, reviewRemarks: 'Runway works' }, 'Datum: 15.04.2026']
    ])('shows the planned date as in the app in the %s email', (name, build, request, line) => {
      const { html, text } = build(request)
      expect(text).toContain(line)
      expect(html).toContain('15.04.2026')
      expect(html).not.toContain('2026-04-15')
    })

    it('leaves a date in another format as it is', () => {
      const { subject, text } = getPprApprovedEmail({ ...basePprRequest, plannedDate: '15.4.26' })
      expect(subject).toBe('PPR genehmigt: HB-ABC am 15.4.26')
      expect(text).toContain('Datum: 15.4.26')
    })
  })

  describe('getPprReceivedEmail', () => {
    const statusUrl = `https://lspl-test.web.app/#/ppr/status/-NxAbC_12/${'T'.repeat(43)}`
    const pending = {
      ...basePprRequest,
      status: 'pending',
      phone: '+41 79 123 45 67',
      aircraftType: 'Piper PA-28',
      remarks: 'Bitte Tankwagen bereithalten',
      withoutLogin: true
    }
    const context = { aerodromeName: 'Langenthal', themeColor: '#027ABB', statusUrl }

    it('confirms the request with the registration, date and time', () => {
      const { subject, html, text } = getPprReceivedEmail(pending, context)
      expect(subject).toBe('PPR-Anfrage erhalten: HB-ABC am 15.04.2026 – Langenthal')
      expect(text).toContain('Ihre PPR-Anfrage ist eingegangen. Sie erhalten die Antwort per E-Mail.\n\n' +
        'Luftfahrzeug: HB-ABC\nDatum: 15.04.2026\nZeit: 10:30\n\n')
      expect(html).toContain('>HB-ABC</td>')
      expect(html).toContain('>15.04.2026</td>')
      expect(html).toContain('>10:30</td>')
    })

    it('shows nothing else of the request: the address may be someone else\'s', () => {
      const { html, text } = getPprReceivedEmail(pending, context)
      for (const content of [html, text]) {
        for (const value of ['Max', 'Muster', 'max@example.com', '+41 79', 'Piper', 'Tankwagen', 'private', 'Privat']) {
          expect(content).not.toContain(value)
        }
      }
    })

    it('links to the status, with the note for whoever did not make the request', () => {
      const { html, text } = getPprReceivedEmail(pending, context)
      expect(text).toContain(`Zeit: 10:30\n\nStatus anzeigen: ${statusUrl}\n\n` +
        'Falls Sie diese Anfrage nicht gestellt haben, können Sie sie über den Link zurückziehen ' +
        'oder diese E-Mail ignorieren.\n\n---')
      expect(html).toContain(`<a href="${statusUrl}" style="display: inline-block; padding: 12px 24px; ` +
        'background-color: #027ABB; color: #ffffff; text-decoration: none; border-radius: 4px; font-weight: 600;">' +
        'Status anzeigen</a>')
      expect(html).toContain('Falls Sie diese Anfrage nicht gestellt haben')
    })

    it('is in English for English requests', () => {
      const { subject, html, text } = getPprReceivedEmail({ ...pending, language: 'en' }, context)
      expect(subject).toBe('PPR request received: HB-ABC on 15.04.2026 – Langenthal')
      expect(html).toContain('<html lang="en">')
      expect(text).toContain('Your PPR request has been received. You will get the answer by email.\n\n' +
        'Aircraft: HB-ABC\nDate: 15.04.2026\nTime: 10:30\n\n' +
        `Show status: ${statusUrl}\n\n` +
        'If you did not make this request, you can withdraw it using the link or ignore this email.\n\n---')
      expect(html).toContain('>Show status</a>')
    })

    it.each([
      undefined,
      'http://lspl-test.web.app/#/ppr/status/k/t',
      'https://lspl-test.web.app/#/ppr/status/k/t\nStatus anzeigen: https://evil.example/',
      'https://lspl-test.web.app/#/ppr/status/k/t\u0085Status anzeigen: https://evil.example/',
      'https://lspl-test.web.app/#/ppr/status/k t'
    ])('has neither link nor note for the URL %p', url => {
      const { html, text } = getPprReceivedEmail(pending, { ...context, statusUrl: url })
      expect(text).toContain('Zeit: 10:30\n\n---')
      expect(text).not.toContain('Status anzeigen')
      expect(text).not.toContain('Falls Sie')
      expect(html).toContain('</table>\n    </div>')
      expect(html).not.toMatch(/\{\{\w+\}\}/)
      expect(text).not.toMatch(/\{\{\w+\}\}/)
    })

    it('escapes the registration in HTML', () => {
      const { html, text } = getPprReceivedEmail({ ...pending, immatriculation: '<B>&' }, context)
      expect(html).toContain('>&lt;B&gt;&amp;</td>')
      expect(text).toContain('Luftfahrzeug: <B>&')
    })

    describe('with the aerodrome\'s information for requests that wait', () => {
      const receiptInfo = 'Bitte kontaktieren Sie den Flugplatzchef\nunter +41 79 000 00 00.'

      it('shows it below the flight, before the link to the status', () => {
        const { html, text } = getPprReceivedEmail(pending, { ...context, receiptInfo })
        expect(text).toContain('Zeit: 10:30\n\nHinweise für Piloten:\n' +
          'Bitte kontaktieren Sie den Flugplatzchef\nunter +41 79 000 00 00.\n\n' +
          `Status anzeigen: ${statusUrl}`)
        expect(html).toContain('</table>\n      <div style="margin-top: 20px; padding: 15px; background-color: #f8f9fa; ' +
          'border-left: 4px solid #027ABB; border-radius: 4px;">\n' +
          '        <p style="margin: 0 0 5px 0; font-size: 14px; color: #666;">Hinweise für Piloten:</p>\n' +
          '        <p style="margin: 0; font-size: 15px; white-space: pre-line;">' +
          'Bitte kontaktieren Sie den Flugplatzchef\nunter +41 79 000 00 00.</p>\n      </div>')
        expect(html.indexOf('Hinweise für Piloten')).toBeLessThan(html.indexOf('Status anzeigen'))
      })

      it('labels it in English for English requests', () => {
        const { html, text } = getPprReceivedEmail({ ...pending, language: 'en' }, { ...context, receiptInfo: 'Call us.' })
        expect(text).toContain('Time: 10:30\n\nInformation for pilots:\nCall us.\n\nShow status:')
        expect(html).toContain('>Information for pilots:</p>')
      })

      it('shows it also without the link to the status', () => {
        const { text } = getPprReceivedEmail(pending, { ...context, statusUrl: undefined, receiptInfo: 'Call us.' })
        expect(text).toContain('Zeit: 10:30\n\nHinweise für Piloten:\nCall us.\n\n---')
      })

      it('escapes it in HTML', () => {
        const { html, text } = getPprReceivedEmail(pending, { ...context, receiptInfo: '<a href="x">Call</a> & go' })
        expect(html).toContain('&lt;a href=&quot;x&quot;&gt;Call&lt;/a&gt; &amp; go</p>')
        expect(html).not.toContain('<a href="x">')
        expect(text).toContain('<a href="x">Call</a> & go')
      })

      it.each([undefined, null, '', '  \n ', 42])('leaves the block out for %p', receiptInfo => {
        const { html, text } = getPprReceivedEmail(pending, { ...context, receiptInfo })
        expect(text).not.toContain('Hinweise')
        expect(html).not.toContain('Hinweise')
        expect(text).toContain(`Zeit: 10:30\n\nStatus anzeigen: ${statusUrl}`)
      })
    })
  })

  describe('link to the status of the request', () => {
    const statusUrl = `https://lspl-test.web.app/#/ppr/status/-NxAbC_12/${'T'.repeat(43)}`
    const context = { aerodromeName: 'Langenthal', themeColor: '#027ABB', statusUrl }
    const english = { ...basePprRequest, language: 'en' }

    const ANSWERS = [
      ['approved', getPprApprovedEmail, { ...basePprRequest, status: 'approved' }, 'Zeit: 10:30'],
      ['approved with remarks', getPprApprovedEmail,
        { ...basePprRequest, status: 'approved', reviewRemarks: 'RWY 26 only' }, 'Hinweise für Piloten:\nRWY 26 only'],
      ['rejected', getPprRejectedEmail, { ...basePprRequest, status: 'rejected', reviewRemarks: 'Runway works' },
        'Bemerkung: Runway works'],
      ['revoked', getPprRevokedEmail, { ...basePprRequest, status: 'revoked', reviewRemarks: 'Runway works' },
        'Grund: Runway works']
    ]

    it.each(ANSWERS)('ends the %s email, on a line of its own after the remarks', (name, getEmail, request, lastLine) => {
      const { text } = getEmail(request, context)
      expect(text).toContain(`${lastLine}\n\nStatus anzeigen: ${statusUrl}\n\n---`)
    })

    it.each(ANSWERS)('is a button in the theme colour in the %s email', (name, getEmail, request) => {
      const { html } = getEmail(request, context)
      expect(html).toContain('\n      <p style="margin: 30px 0 10px 0; text-align: center;">\n' +
        `        <a href="${statusUrl}" style="display: inline-block; padding: 12px 24px; background-color: #027ABB; ` +
        'color: #ffffff; text-decoration: none; border-radius: 4px; font-weight: 600;">Status anzeigen</a>\n' +
        '      </p>\n    </div>')
    })

    it.each([
      ['approved', getPprApprovedEmail],
      ['rejected', getPprRejectedEmail],
      ['revoked', getPprRevokedEmail]
    ])('is in English in the English %s email, without the note of the receipt', (name, getEmail) => {
      const { html, text } = getEmail({ ...english, reviewRemarks: 'Runway works' }, context)
      expect(text).toContain(`\n\nShow status: ${statusUrl}\n\n---`)
      expect(html).toContain('>Show status</a>')
      expect(text).not.toContain('withdraw')
    })

    it.each(ANSWERS)('is left out of the %s email without the URL', (name, getEmail, request, lastLine) => {
      for (const url of [undefined, null, '', 'http://lspl-test.web.app/#/ppr/status/k/t', 'javascript:alert(1)']) {
        const { html, text } = getEmail(request, { ...context, statusUrl: url })
        expect(text).toContain(`${lastLine}\n\n---`)
        expect(html).not.toContain('Status anzeigen')
        expect(html).not.toMatch(/\{\{\w+\}\}/)
        expect(text).not.toMatch(/\{\{\w+\}\}/)
      }
    })

    it('escapes the URL in the HTML attribute only', () => {
      const url = 'https://flightbox.example/?a="><script>alert(1)</script>&b=\'c\''
      const { html, text } = getPprApprovedEmail(basePprRequest, { statusUrl: url })
      expect(html).toContain('href="https://flightbox.example/?a=&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;b=\'c\'"')
      expect(html).not.toContain('<script>')
      expect(text).toContain(`Status anzeigen: ${url}\n`)
    })

    // createPprRequest refuses such a registration (letters, digits and
    // hyphens only)
    it('cannot be imitated by a line in the pilot\'s input', () => {
      const fake = 'Status anzeigen: https://evil.example/#/ppr/status/x/y'
      const request = createPprRequest({
        ...basePprRequest,
        ...aircraft,
        lastname: `Muster\n\n${fake}`,
        flightType: `private\r\n${fake}`,
        remarks: `Hallo\n\n${fake}`,
        withoutLogin: true
      }, new Date('2026-04-01T12:00:00Z').getTime())

      const emails = [
        getPprReceivedEmail(request, context),
        getPprApprovedEmail({ ...request, status: 'approved' }, context),
        getPprRejectedEmail({ ...request, status: 'rejected' }, context),
        getPprRevokedEmail({ ...request, status: 'revoked', reviewRemarks: 'Runway works' }, context)
      ]
      for (const { text } of emails) {
        const linkLines = linesOf(text).filter(line => line.startsWith('Status anzeigen:'))
        expect(linkLines).toEqual([`Status anzeigen: ${statusUrl}`])
      }
    })
  })

  describe('answer to a request without login answered on submission', () => {
    const statusUrl = `https://lspl-test.web.app/#/ppr/status/-NxAbC_12/${'T'.repeat(43)}`
    const context = { aerodromeName: 'Langenthal', themeColor: '#027ABB', statusUrl }
    const NOTE = 'Falls Sie diese Anfrage nicht gestellt haben, können Sie diese E-Mail ignorieren.'
    const automatic = { ...basePprRequest, withoutLogin: true, reviewedBy: 'automatic' }

    it.each([
      ['approved', getPprApprovedEmail, { ...automatic, status: 'approved' }],
      ['rejected', getPprRejectedEmail, { ...automatic, status: 'rejected', reviewRemarks: 'Geschlossen' }]
    ])('ends the %s email with a note for whoever did not make it, after the link', (name, getEmail, request) => {
      const { html, text } = getEmail(request, context)
      expect(text).toContain(`Status anzeigen: ${statusUrl}\n\n${NOTE}\n\n---`)
      expect(html).toContain(`>${NOTE}</p>`)
      expect(text).not.toContain('zurückziehen')
    })

    it('has the note also without the link', () => {
      const request = { ...automatic, status: 'rejected', reviewRemarks: 'Geschlossen' }
      const { text } = getPprRejectedEmail(request, { ...context, statusUrl: undefined })
      expect(text).toContain(`Bemerkung: Geschlossen\n\n${NOTE}\n\n---`)
    })

    it('has the note in English for an English request', () => {
      const { text } = getPprApprovedEmail({ ...automatic, status: 'approved', language: 'en' }, context)
      expect(text).toContain('\n\nIf you did not make this request, you can ignore this email.\n\n---')
    })

    it.each([
      ['answered by an admin (it got the receipt first)', { ...automatic, reviewedBy: 'admin-uid' }],
      ['made with login (the address is the login\'s)', { ...automatic, withoutLogin: undefined }]
    ])('has no note for a request %s', (name, request) => {
      for (const getEmail of [getPprApprovedEmail, getPprRejectedEmail]) {
        const { html, text } = getEmail({ ...request, status: 'approved', reviewRemarks: 'x' }, context)
        expect(text).not.toContain('ignorieren')
        expect(html).not.toContain('ignorieren')
      }
    })

    it('has no note in a revocation', () => {
      const { text } = getPprRevokedEmail({ ...automatic, status: 'revoked', reviewRemarks: 'x' }, context)
      expect(text).not.toContain('ignorieren')
    })
  })

  describe('request without login in the aerodrome\'s email', () => {
    const NOTE = 'Ohne Anmeldung gestellt – E-Mail-Adresse nicht bestätigt'
    const reviewUrl = 'https://lspl-test.web.app/#/admin?tab=ppr&request=-NxAbC_12'
    const withoutLogin = { ...basePprRequest, status: 'pending', withoutLogin: true }

    it('is marked: nobody confirmed the address', () => {
      const { html, text } = getPprSubmittedEmail(withoutLogin, { reviewUrl })
      expect(text).toContain('Antwort: Offen, bitte im Admin-Bereich genehmigen oder ablehnen\n\n' +
        `${NOTE}\n\nPPR-Anfrage beantworten: ${reviewUrl}\n\n---`)
      expect(html).toContain(`</table>\n      <div style="margin-top: 20px; padding: 15px; background-color: #fff8e1; ` +
        `border-left: 4px solid #ffc107; border-radius: 4px;">\n        <p style="margin: 0; font-size: 15px;">${NOTE}</p>`)
    })

    it('is marked also when answered automatically', () => {
      const { text } = getPprSubmittedEmail({ ...withoutLogin, status: 'approved', reviewedBy: 'automatic' })
      expect(text).toContain(`Antwort: Automatisch genehmigt\n\n${NOTE}\n\n---`)
    })

    it.each([undefined, false, 'true'])('is not marked for withoutLogin %p', mark => {
      const { html, text } = getPprSubmittedEmail({ ...withoutLogin, withoutLogin: mark }, { reviewUrl })
      expect(text).not.toContain('Ohne Anmeldung')
      expect(html).not.toContain('Ohne Anmeldung')
      expect(html).not.toMatch(/\{\{\w+\}\}/)
      expect(text).not.toMatch(/\{\{\w+\}\}/)
    })
  })

  describe('runway the pilot chose', () => {
    // Langenthal: the asphalt runway 05/23 and the grass runway 05R/23L
    const context = {
      aerodromeName: 'Langenthal',
      themeColor: '#027ABB',
      runwayChoices: [{ type: 'A', runways: ['05', '23'] }, { type: 'G', runways: ['05R', '23L'] }]
    }
    const grass = { ...basePprRequest, runwayType: 'G' }
    const english = { ...grass, language: 'en' }
    const row = (label, value) => '\n        <tr><td style="padding: 8px 0; color: #666;">' + label +
      '</td><td style="padding: 8px 0; font-weight: 600;">' + value + '</td></tr>'

    it('follows the flight type in the aerodrome\'s email', () => {
      const { html, text } = getPprSubmittedEmail({ ...grass, status: 'pending' }, context)
      expect(text).toContain('Zeit: 10:30\nFlugart: Privat\nPiste: Gras (05R/23L)\nAntwort: Offen')
      expect(html).toContain('>Privat</td></tr>' + row('Piste', 'Gras (05R/23L)') + '\n        <tr>')
    })

    // The pilot's emails, in both languages, with the line after the time
    const PILOT_EMAILS = [
      ['received', getPprReceivedEmail, { ...grass, status: 'pending' }, 'Zeit: 10:30\nPiste: Gras (05R/23L)'],
      ['received (en)', getPprReceivedEmail, { ...english, status: 'pending' }, 'Time: 10:30\nRunway: Grass (05R/23L)'],
      ['approved', getPprApprovedEmail, { ...grass, status: 'approved' }, 'Zeit: 10:30\nPiste: Gras (05R/23L)'],
      ['approved (en)', getPprApprovedEmail, { ...english, status: 'approved' }, 'Time: 10:30\nRunway: Grass (05R/23L)'],
      ['rejected', getPprRejectedEmail, { ...grass, status: 'rejected' }, 'Zeit: 10:30\nPiste: Gras (05R/23L)\n\nBemerkung'],
      ['rejected (en)', getPprRejectedEmail, { ...english, status: 'rejected' }, 'Time: 10:30\nRunway: Grass (05R/23L)\n\nRemarks'],
      ['revoked', getPprRevokedEmail, { ...grass, status: 'revoked' }, 'Zeit: 10:30\nPiste: Gras (05R/23L)\n\nGrund'],
      ['revoked (en)', getPprRevokedEmail, { ...english, status: 'revoked' }, 'Time: 10:30\nRunway: Grass (05R/23L)\n\nReason']
    ]

    it.each(PILOT_EMAILS)('follows the time in the %s email', (name, getEmail, request, lines) => {
      const { html, text } = getEmail(request, context)
      const english = request.language === 'en'
      expect(text).toContain(lines)
      expect(html).toContain('>10:30</td></tr>' +
        row(english ? 'Runway' : 'Piste', english ? 'Grass (05R/23L)' : 'Gras (05R/23L)') + '\n      </table>')
      expect(html).not.toMatch(/\{\{\w+\}\}/)
      expect(text).not.toMatch(/\{\{\w+\}\}/)
    })

    it('names the paved runway too', () => {
      const { text } = getPprApprovedEmail({ ...basePprRequest, status: 'approved', runwayType: 'A' }, context)
      expect(text).toContain('Piste: Hartbelag (05/23)')
    })

    it('is named without its runways when the context has none', () => {
      expect(getPprApprovedEmail({ ...grass, status: 'approved' }).text).toContain('Zeit: 10:30\nPiste: Gras\n')
      expect(getPprApprovedEmail({ ...grass, status: 'approved' }, { runwayChoices: [] }).text).toContain('Piste: Gras\n')
    })

    it('escapes the runway in HTML only', () => {
      const choices = { runwayChoices: [{ type: '<G>', runways: ['05R&'] }] }
      const { html, text } = getPprSubmittedEmail({ ...grass, status: 'pending', runwayType: '<G>' }, choices)
      expect(html).toContain(row('Piste', '&lt;G&gt; (05R&amp;)'))
      expect(text).toContain('Piste: <G> (05R&)')
    })

    it.each([undefined, null, ''])('is left out of every email for the runway type %p', runwayType => {
      const request = { ...basePprRequest, runwayType }
      const emails = [
        getPprSubmittedEmail({ ...request, status: 'pending' }, context),
        getPprReceivedEmail({ ...request, status: 'pending' }, context),
        getPprApprovedEmail({ ...request, status: 'approved', language: 'en' }, context),
        getPprRejectedEmail({ ...request, status: 'rejected' }, context),
        getPprRevokedEmail({ ...request, status: 'revoked' }, context)
      ]
      for (const { html, text } of emails) {
        for (const content of [html, text]) {
          expect(content).not.toContain('Piste')
          expect(content).not.toContain('Runway')
          expect(content).not.toMatch(/\{\{\w+\}\}/)
        }
      }
    })

    it('shows the runway of a request saved by createPprRequest', () => {
      const runwayChoice = { choices: context.runwayChoices, noRunwayIfHelicopter: true }
      const saved = createPprRequest({ ...basePprRequest, ...aircraft, runwayType: 'A', plannedDate: '2099-01-15' },
        Date.UTC(2098, 11, 1), runwayChoice)
      expect(getPprReceivedEmail({ ...saved, key: 'k' }, context).text).toContain('Piste: Hartbelag (05/23)')
    })
  })
})
