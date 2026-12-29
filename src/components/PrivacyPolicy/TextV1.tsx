import React from 'react';
import newLineToBr from '../../util/newLineToBr';
import type { PrivacyPolicyTextProps } from './PrivacyPolicy';

// The standard text of the privacy policy, version 1. German only: it is
// the binding version, and the pages of the aerodromes are German too.
//
// Never change what it says: aerodromes published it as it is. A change of
// the content is a new version (TEXTS in PrivacyPolicy.tsx), which visitors
// see once an admin has checked and published it.
//
// The facts are those of the data processing agreement
// (flightbox.aero/avv); keep both in step.

const FLIGHTBOX_ACCOUNT_POLICY = 'https://app.flightbox.aero/privacy';
const CUSTOMS_ACCOUNT_POLICY = 'https://customs.opendigital.ch/privacy';

const Link = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
);

const DAYS_PER_YEAR = 365;

function periodText(days: number) {
  if (days % DAYS_PER_YEAR === 0) {
    const years = days / DAYS_PER_YEAR;
    return years === 1 ? '1 Jahr' : `${years} Jahre`;
  }
  return days === 1 ? '1 Tag' : `${days} Tage`;
}

// Set before publishing; removed afterwards, the data is simply kept
const period = (days: number | null, suffix = '') =>
  (days === null ? 'solange wir die Daten brauchen' : `${periodText(days)}${suffix}`);

type Row = [string, string];

const Table = ({ head, rows }: { head: string[]; rows: string[][] }) => (
  <table>
    <thead>
      <tr>{head.map(label => <th key={label} scope="col">{label}</th>)}</tr>
    </thead>
    <tbody>
      {rows.map(cells => (
        <tr key={cells.join('|')}>
          {cells.map((cell, i) => <td key={i} data-label={head[i]}>{cell}</td>)}
        </tr>
      ))}
    </tbody>
  </table>
);

const TextV1 = ({ details, facts, retention }: PrivacyPolicyTextProps) => {
  const { operator, address, email, customs, additions } = details;

  const dataRows: Row[] = [
    facts.personalLogins
      ? ['Anmeldung und Profil', 'Name, E-Mail-Adresse, Telefonnummer, Flugzeuge, Zeitpunkt der Anmeldung']
      : ['Anmeldung', 'Benutzername und Zeitpunkt der Anmeldung'],
    ['Abflüge und Ankünfte', 'Name, Kontaktangaben, Flugzeug (Immatrikulation, Typ, Gewicht), Datum, Zeit, Route, '
      + 'Start- oder Zielort, Anzahl Passagiere, Bemerkungen'],
    facts.invoices
      ? ['Landetaxen und Rechnungen', 'Betrag, Zahlungsart, Rechnungsempfänger']
      : ['Landetaxen', 'Betrag, Zahlungsart'],
    ...(facts.ppr
      ? [['PPR-Anfragen', 'Name, Kontaktangaben, geplanter Flug, Flugzeug, Bemerkungen, unsere Antwort'] as Row]
      : []),
    ['Nachrichten an uns', 'Name, Kontaktangaben, Inhalt der Nachricht'],
    ...(facts.members ? [['Mitgliederverwaltung', 'Name, Mitgliedernummer'] as Row] : []),
  ];

  const firebaseAuth = facts.firebaseAuth || customs;
  const providers = [
    ['Open Digital', 'Betrieb und Support', 'Schweiz'],
    ['Google (Google Cloud, Firebase)', 'Datenbank und Betrieb', 'EU'],
    ['Google (Firebase Hosting)', 'Auslieferung der Website', 'weltweit, nur technische Daten wie die IP-Adresse'],
    ...(firebaseAuth
      ? [['Google (Firebase Authentication)', facts.firebaseAuth ? 'Anmeldung' : 'Anmeldung bei Customs', 'USA']]
      : []),
    ['Mailgun', 'Versand von E-Mails', 'EU (Deutschland)'],
    ['Sentry', 'Fehlermeldungen von Flightbox', 'EU (Deutschland)'],
    ...(facts.stripe ? [['Stripe', 'Kartenzahlungen und Online-Zahlungen', 'EU (Irland) und USA']] : []),
  ];

  const sections: [string, React.ReactNode][] = [
    ['Wer ist verantwortlich?', <>
      <p>Verantwortlich ist:</p>
      <address>{operator}<br/>{newLineToBr(address)}<a href={`mailto:${email}`}>{email}</a></address>
      <p>
        {customs ? 'Flightbox und Customs betreibt' : 'Flightbox betreibt'} der Verein Open Digital, Winterthur, in
        unserem Auftrag.
      </p>
      {(facts.flightboxAccount || customs) && <>
        <p>Für Ihr persönliches Benutzerkonto ist Open Digital selbst verantwortlich:</p>
        <ul>
          {facts.flightboxAccount && (
            <li>Flightbox-Konto und Flightbox-App: <Link href={FLIGHTBOX_ACCOUNT_POLICY}>Datenschutzerklärung der
              Flightbox-App</Link></li>
          )}
          {customs && (
            <li>Konto bei Customs: <Link href={CUSTOMS_ACCOUNT_POLICY}>Datenschutzerklärung von Customs</Link></li>
          )}
        </ul>
      </>}
    </>],

    ['Welche Daten bearbeiten wir in Flightbox?', <>
      <Table head={['Wofür', 'Welche Daten']} rows={dataRows}/>
      <p>
        Wir brauchen diese Daten, um den Flugbetrieb abzuwickeln, Flugbewegungen zu erfassen, Landetaxen abzurechnen
        und Sie bei Fragen zu erreichen. Beim Aufruf fallen zudem technische Daten an, etwa die IP-Adresse und der
        Browsertyp. Sie dienen dem Betrieb, der Sicherheit und der Behebung von Fehlern.
      </p>
      <p>
        {facts.personalLogins
          ? 'In der Bewegungsliste sehen Sie nur Ihre eigenen Flüge. Alle Flüge sehen nur die Flugplatzverwaltung und '
            + 'Personen, denen sie Lesezugriff gibt.'
          : 'Wer angemeldet ist, sieht in der Bewegungsliste alle Flüge, einschliesslich Name und Bemerkungen.'}
      </p>
    </>],

    ...(customs ? [['Welche Daten bearbeiten wir bei Zollanmeldungen (Customs)?', <>
      <p>Für die Zollanmeldung eines Fluges über die Grenze bearbeiten wir:</p>
      <ul>
        <li><strong>Besatzung und Passagiere:</strong> Name, Adresse, Geburtsdatum, Nationalität, Nummer von Pass oder
          Identitätskarte</li>
        <li><strong>Kontakt:</strong> E-Mail-Adresse und Telefonnummer der anmeldenden Person</li>
        <li><strong>Flug:</strong> Datum, Zeiten, Abflug- und Ankunftsort, Flugzeug</li>
        <li><strong>Gebühren:</strong> Betrag, Zahlungsart, Rechnungsempfänger</li>
        <li><strong>Verlauf:</strong> Änderungen, Annullierung und Zeitpunkt der Weiterleitung</li>
      </ul>
      <p>
        Wir leiten die Anmeldung an die zuständigen Behörden weiter. Bei einer Selbstdeklaration geht sie direkt und
        ohne Prüfung durch uns an die Behörden.
      </p>
      <p>
        Melden Sie weitere Personen an, informieren Sie diese bitte darüber. Ohne die Angaben können wir die
        Zollanmeldung nicht weiterleiten.
      </p>
    </>] as [string, React.ReactNode]] : []),

    ['Wer erhält die Daten?', <>
      <p>
        Zugriff haben bei uns nur Personen, die ihn für ihre Aufgabe brauchen, etwa Flugplatzleitung und Buchhaltung.
        Wir verkaufen keine Daten und verwenden sie nicht für Werbung. Behörden erhalten Daten, soweit wir dazu
        verpflichtet sind.
      </p>
      <p>Für den Betrieb setzen wir und Open Digital diese Dienstleister ein:</p>
      <Table head={['Dienstleister', 'Aufgabe', 'Ort der Bearbeitung']} rows={providers}/>
      {facts.stripe && <p>Kartendaten gehen direkt an Stripe. Wir erhalten sie nicht.</p>}
    </>],

    ['Gelangen Daten ins Ausland?', <p>
      Ja. Die Daten werden hauptsächlich in der EU gespeichert. Einzelne Dienstleister bearbeiten Daten auch in den USA
      oder weiteren Ländern, siehe oben. Der Schutz ist mit Standardvertragsklauseln vertraglich abgesichert.
    </p>],

    ['Wie lange bewahren wir die Daten auf?', <>
      <ul>
        <li><strong>Abflüge und Ankünfte:</strong> {period(retention.movements)}. {retention.movements !== null
          && `Danach werden Name, Kontaktangaben, Immatrikulation${facts.invoices ? ', Rechnungsempfänger' : ''} und `
            + 'Bemerkungen entfernt. Die übrigen Angaben wie Datum, Flugzeugtyp und Taxen bleiben für die Statistik '
            + 'erhalten.'}</li>
        {facts.ppr && (
          <li><strong>PPR-Anfragen:</strong> {period(retention.ppr, ' nach dem geplanten Flug')}</li>
        )}
        <li><strong>Nachrichten:</strong> {period(retention.messages)}</li>
        {facts.personalLogins && <li><strong>Profil:</strong> bis Sie die Löschung verlangen</li>}
        {customs && (
          <li><strong>Zollanmeldungen:</strong> solange wir sie als Nachweis gegenüber den Behörden oder für die
            Abrechnung brauchen</li>
        )}
        <li><strong>Rechnungen und Buchungsbelege:</strong> 10 Jahre (gesetzliche Pflicht)</li>
      </ul>
      <p>In Sicherungskopien können gelöschte Daten noch einige Wochen enthalten sein.</p>
    </>],

    ['Gibt es Tracking?', <p>
      Nein. {customs ? 'Flightbox und Customs verwenden' : 'Flightbox verwendet'} keine Werbe- oder Analyse-Tools. In
      Ihrem Browser wird nur gespeichert, was für die Anmeldung und Ihre Einstellungen nötig ist.
    </p>],

    ['Welche Rechte haben Sie?', <>
      <p>Sie können jederzeit:</p>
      <ul>
        <li>Auskunft über Ihre Daten verlangen</li>
        <li>falsche Daten berichtigen lassen</li>
        <li>Ihre Daten löschen lassen, soweit wir sie nicht aufbewahren müssen</li>
        <li>der Bearbeitung widersprechen oder sie einschränken lassen</li>
        <li>Ihre Daten in einem gängigen Format erhalten</li>
      </ul>
      <p>
        Schreiben Sie dafür an <a href={`mailto:${email}`}>{email}</a>. Sie können sich auch beim Eidgenössischen
        Datenschutz- und Öffentlichkeitsbeauftragten (<Link href="https://www.edoeb.admin.ch">edoeb.admin.ch</Link>)
        melden, in der EU bei der Datenschutzbehörde Ihres Wohnorts.
      </p>
      <p>
        Falls die Datenschutz-Grundverordnung der EU (DSGVO) gilt, stützen wir uns auf die Abwicklung Ihres Fluges
        (Art. 6 Abs. 1 lit. b), gesetzliche Pflichten (lit. c) und unser berechtigtes Interesse an einem sicheren und
        geordneten Flugbetrieb (lit. f).
      </p>
    </>],

    ...(additions ? [['Weitere Angaben', <p>{newLineToBr(additions)}</p>] as [string, React.ReactNode]] : []),

    ['Änderungen', <p>
      Wir können diese Datenschutzerklärung anpassen. Es gilt die hier veröffentlichte Fassung.
    </p>],
  ];

  return (
    <>
      <p>
        Diese Datenschutzerklärung gilt, wenn Sie bei uns Flüge in Flightbox erfassen
        {customs && ' oder über Customs eine Zollanmeldung einreichen'}.
      </p>
      {sections.map(([title, content], i) => (
        <section key={title}>
          <h2>{i + 1}. {title}</h2>
          {content}
        </section>
      ))}
    </>
  );
};

export default TextV1;
