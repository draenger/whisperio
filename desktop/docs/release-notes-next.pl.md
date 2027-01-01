# Whisperio, następna wersja: szkic opisu wydania

<!-- Wpisać numer wersji, gdy będzie znany. W porównaniu z 1.6.2. -->

**Skasowanie nagrania usuwa teraz także jego tekst, dzień można podsumować i posortować, a pierwszy start to jedna strona.**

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
- **Kategorie.** Work, Personal, Ideas, Messages, Code, To-do i własne. „Sort with AI” może je uzupełnić dla całego dnia;
  kategorie wybrane ręcznie zostają.
- **Zapis do pliku.** Jedna notatka albo cały dzień, jako Markdown lub zwykły tekst.
- **Ponowna transkrypcja u innego dostawcy.** Lista mówi, dokąd trafiłby dźwięk, i dostaje go tylko wybrany dostawca.
- **Mniej na dysku.** Można zostawiać sam tekst albo automatycznie kasować stare nagrania po 7, 30 lub 90 dniach albo po roku.
  Jedno i drugie jest wyłączone, dopóki tego nie włączysz.
- **Windows: tekst może trafić do okna, w którym zaczęto mówić**, nawet jeśli w trakcie przejdziesz do innego. Nowi
  użytkownicy mają to włączone. Po aktualizacji włącz to w Settings, General.
- **Windows: nic nie jest wklejane w pole hasła**, jeśli system mówi, że to takie pole. Nie dotyczy to przeglądarek.
- **„Check key”** pyta dostawcę, czy klucz działa.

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

## Zmienione

- Nowa ikona: turkusowy duch z aplikacji na iPhone'a. Windows może pokazywać starą do wylogowania i ponownego zalogowania.
- Command mode nie ma skrótu, dopóki go nie wybierzesz, bo Ctrl+Shift+C kopiuje w terminalach. Po aktualizacji Twój zostaje.
- Pojedyncze litery i skróty takie jak Ctrl+C nie mogą już być skrótami globalnymi. Zapisany wcześniej zostanie wskazany.
- „Hold to talk” zniknęło na Linuksie, gdzie nigdy nie działało.

Pełna lista: `desktop/CHANGELOG.md` (po angielsku)
