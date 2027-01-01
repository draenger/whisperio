# Whisperio, następna wersja: szkic opisu wydania

<!-- Proponowany numer: 1.7.0. W porównaniu z 1.6.2; to, co ma już 1.6.3, jest w osobnej części. -->

**Skasowanie nagrania usuwa teraz także jego tekst, obok nagrań jest notatnik, a aplikacja nie mówi już, że coś się udało,
gdy się nie udało.**

## Przeczytaj przed aktualizacją

- **Skasowane teksty.** We wcześniejszych wersjach skasowanie jednego nagrania usuwało je z aplikacji razem z dźwiękiem, ale
  jego tekst zostawał w pliku historii na komputerze. Pierwsze uruchomienie tej wersji usuwa te teksty na dobre. Jeden
  wyjątek: to, co w 1.6 usunięto przez „Delete this day”, może jeszcze być w starej kopii zapasowej historii.
- **Tytuły okien.** Przy włączonym „Match tone to the app” historia zapisywała też tytuł okna, do którego trafiał tekst.
  Tytuły nie są już zapisywane, a stare znikają przy pierwszym uruchomieniu.
- **OpenAI przez inny adres.** Klucz OpenAI trafia teraz tylko do OpenAI. Jeśli używasz AI cleanup przez inny adres, funkcja
  czeka, aż wybierzesz dla niego klucz w Settings, Providers.

Nagrania, ustawienia i klucze zostają.

## Nowe

- **Pierwszy start na jednej stronie.** Wybierasz dostawcę, wklejasz klucz i widzisz, czy działają mikrofon i skrót.
- **Kto dostał dźwięk.** Każde nowe nagranie mówi, czy zostało na tym komputerze, czy trafiło do dostawców i których.
- **Podsumowanie dnia.** Po kliknięciu „Summarize day” Twój dostawca AI pisze krótkie podsumowanie. Przed pierwszym aplikacja
  mówi, kto dostanie tekst, i czeka na zgodę.
- **Notatnik.** Strona na każdy dzień, nad nagraniami, do pisania obok tego, co podyktowano. Zapisuje się w trakcie pisania
  i jest szyfrowany, gdy szyfrowana jest historia. Skasowanie nagrań go nie rusza, chyba że to zaznaczysz.
- **Tydzień.** Ile słów podyktowano, a na życzenie także podsumowanie tygodnia. Aplikacja pyta, zanim wyśle tekst.
- **Własny styl w „Clean up”.** Opisujesz go swoimi słowami, a Twój dostawca AI pisze instrukcję. Gotowe są też „Key points”
  i „Summary”.
- **„Cancel” dla AI.** „Clean up” i Command mode mają przycisk „Cancel” i kończą się po dwóch minutach bez odpowiedzi. Tekst
  zostaje taki, jaki był.
- **Kategorie.** Work, Personal, Ideas, Messages, Code, To-do i własne. „Sort with AI” może je uzupełnić dla całego dnia;
  kategorie wybrane ręcznie zostają.
- **Zapis do pliku.** Jedna notatka albo cały dzień, jako Markdown lub zwykły tekst.
- **Ponowna transkrypcja u innego dostawcy.** Lista mówi, dokąd trafiłby dźwięk, i dostaje go tylko wybrany dostawca.
- **Mniej na dysku.** Można zostawiać sam tekst albo automatycznie kasować stare nagrania po 7, 30 lub 90 dniach albo po roku.
  Jedno i drugie jest wyłączone, dopóki tego nie włączysz.
- **Windows: tekst może trafić do okna, w którym zaczęto mówić**, nawet jeśli w trakcie przejdziesz do innego. Nowi
  użytkownicy mają to włączone. Po aktualizacji włącz to w Settings, General.
- **Windows: nic nie jest wklejane w pole hasła**, jeśli system mówi, że to takie pole. Nie dotyczy to przeglądarek.
- **Windows: „Always press Enter after pasting”**, czyli Enter po każdym wklejeniu. Wyłączone, dopóki tego nie włączysz.
- **„Check key”** pyta dostawcę, czy klucz działa.

## Aplikacja mówi, co naprawdę się stało

- **„Pasted” znaczy wklejone.** Gdy inny program trzyma schowek, aplikacja próbuje jeszcze raz, a potem mówi „Not pasted”.
  Wcześniej mogła wkleić to, co było w schowku przedtem.
- **„Saved” znaczy zapisane.** Ustawienia mówią, gdy klucza API nie udało się zapisać albo usunąć.
- **„You're up to date”** nie pojawia się, gdy sprawdzenie się nie udało, na przykład bez internetu.
- **Po kasowaniu** aplikacja mówi, gdy plik audio jest jeszcze na dysku, bo używa go inny program. Skasuje go następne
  uruchomienie. „Erase all” liczy też kopie zapasowe nagrań i nie wracają one już jako nagrania.
- **Start z komputerem:** General mówi, gdy przełącznik jest włączony, ale Windows nie uruchomi aplikacji.
- Synchronizacja z GitHubem nie zastępuje już dobrych kluczy w repozytorium pustymi.

## Bezpieczniejsze nagrywanie

- Nagranie zapisuje się w trakcie mówienia. Po awarii jest w historii i można je przepisać jeszcze raz. Przy wyłączonym
  „Save recordings” dyktowanie nie jest zapisywane.
- Mikrofon włącza się dopiero, gdy na ekranie jest pasek nagrywania z przyciskiem Stop.
- Inny skrót naciśnięty w trakcie dyktowania już go nie wyrzuca. Robi to tylko Escape.

## Naprawione

- Ustawienie zmienione tuż przed zamknięciem okna przepadało.
- „Check key”, AI cleanup, Replicate i AssemblyAI nie działały za systemowym serwerem proxy.
- Błędy mówią, co się stało i co zrobić. Konto bez środków nie jest już zgłaszane jako „too many requests”.
- Command mode bez klucza AI mówi, że brakuje klucza.
- Ustawienia i historia działają z klawiatury i z czytnikiem ekranu.

## Jest też w 1.6.3

Przy przejściu z 1.6.2 lub starszej wersji to także nowość:

- **Modele.** OpenAI wyłącza modele, których używają starsze wersje: 14 stycznia 2027 te do AI cleanup i Command mode,
  a 26 lutego 2027 te do dyktowania. Aplikacja używa nowych i zastępuje wybrany model, który znika. Zmienione są też modele
  Anthropic, Mistral i AssemblyAI.
- **Rozmowy.** Od 26 lutego 2027 OpenAI nie rozróżnia mówiących osób. Włącz do rozmów ElevenLabs, Deepgram albo AssemblyAI.
  Do tego czasu OpenAI przyjmuje też rozmowy dłuższe niż 30 sekund.
- **Połowa odpowiedzi** AI albo odmowa nie zastępuje już Twojego tekstu.
- **Klucze API.** Zapisany klucz, którego przez chwilę nie dało się odczytać, mógł zostać skasowany przy następnej zmianie
  w ustawieniach. To już się nie zdarza, a ustawienia mówią, że klucza nie da się odczytać.

## Zmienione

- Providers i Recordings są spokojniejsze: dni nazywają się Today i Yesterday, a rzadko potrzebne rzeczy są zwinięte.
  Sortowanie, zapis i kasowanie dnia są obok niego, pod „More”.
- Długa historia otwiera się szybciej, bo na początku rysowane są tylko najnowsze nagrania.

- Nowa ikona: turkusowy duch z aplikacji na iPhone'a. Windows może pokazywać starą do wylogowania i ponownego zalogowania.
- Command mode nie ma skrótu, dopóki go nie wybierzesz, bo Ctrl+Shift+C kopiuje w terminalach. Po aktualizacji Twój zostaje.
- Pojedyncze litery i skróty takie jak Ctrl+C nie mogą już być skrótami globalnymi. Zapisany wcześniej zostanie wskazany.
- „Hold to talk” zniknęło na Linuksie, gdzie nigdy nie działało.

Pełna lista: `desktop/CHANGELOG.md` (po angielsku)
