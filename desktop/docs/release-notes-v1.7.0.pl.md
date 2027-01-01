# Whisperio v1.7.0: więcej możliwości z nagraniami

Platformy: **Windows** i **Linux**. Wersja na macOS pojawi się osobno.

Nagrania mają teraz kategorie, notatnik i podsumowania, które na życzenie pisze Twój dostawca AI. Whisperio mówi też wprost,
gdy coś się nie udało.

## Przeczytaj przed aktualizacją

- Teksty skasowanych nagrań znikają **na dobre**. Wcześniejsze wersje kasowały dźwięk pojedynczego nagrania, ale jego tekst
  zostawał w pliku historii na komputerze. Pierwsze uruchomienie 1.7.0 usuwa te teksty. To, co w 1.6 usunięto przez „Delete this
  day”, może jeszcze być w starej kopii zapasowej historii.
- Znikają też tytuły okien. Przy włączonym „Match tone to the app” historia zapisywała tytuł okna, do którego trafiał tekst.
  Wersja 1.7.0 już tego nie robi.
- Klucz OpenAI trafia teraz tylko do OpenAI. AI cleanup przez inny adres czeka, aż wybierzesz dla niego klucz w Settings,
  Providers. Po powrocie do 1.6 klucz OpenAI znów trafia pod ten adres.
- Powrót do 1.6 z uszkodzonym plikiem ustawień mógł wysłać dźwięk do OpenAI, choć nikt go nie wybrał. Po pierwszym uruchomieniu
  1.7.0 to się już nie dzieje: 1.6 nic nie wysyła i prosi o ustawienia.
- OpenAI wyłącza modele, których używają starsze wersje: dla AI cleanup 14 stycznia 2027, dla dyktowania 26 lutego. Wersja 1.7.0
  używa nowych. Od 26 lutego OpenAI nie rozróżnia osób, więc do rozmów potrzebny będzie ElevenLabs, Deepgram albo AssemblyAI.

Nagrania, ustawienia i klucze zostają.

## Nowe

- Nad nagraniami jest notatnik, ze stroną na każdy dzień.
- Podsumowanie dnia lub tygodnia. Przed pierwszym Whisperio mówi, kto dostanie tekst, i czeka na Twoją zgodę.
- Kategorie: sześć gotowych i własne. „Sort with AI” uzupełnia je dla całego dnia i nie zmienia Twoich wyborów.
- Każde nowe nagranie wymienia dostawców, którzy dostali dźwięk, albo mówi, że zostało na tym komputerze.
- Jedną notatkę albo cały dzień zapiszesz do pliku, jako Markdown lub zwykły tekst.
- „Transcribe again” działa też u wybranego dostawcy. Tylko on dostaje dźwięk.
- Można zostawiać sam tekst albo kasować stare nagrania po wybranym czasie. Na początku jedno i drugie jest wyłączone.
- Pierwszy start mieści się na jednej stronie: dostawca, klucz, mikrofon i skrót.
- Opisz własny styl dla „Clean up”, a Twój dostawca AI napisze instrukcję.
- Na Windows tekst może trafić do okna, w którym zaczęto mówić, nawet jeśli jesteś już w innym. Nowi użytkownicy mają to
  włączone. Po aktualizacji włącz to w Settings, General. Drugi przełącznik naciska Enter po wklejeniu i jest wyłączony u wszystkich.

## Twoje słowa są bezpieczniejsze

- Nagranie zapisuje się na dysk w trakcie mówienia, więc awaria go nie zabiera. Przy wyłączonym „Save recordings to disk”
  dyktowanie nie jest zapisywane.
- Przy wyłączonym zapisie nieudane dyktowanie czeka na pasku nagrywania z przyciskami „Try again”, „Save” i „Discard”. Jest
  tylko w pamięci, a zamknięcie Whisperio je kasuje. Na Windows „Try again” wkleja tekst tylko do okna, w którym zaczęto mówić.
  Na Linuksie tekst trafia do schowka.
- Gdy powstaje tekst, na pasku jest przycisk „Cancel”. Przerywa on też wysyłanie, więc następny dostawca nic nie dostaje.
- Długie dyktowanie ma więcej czasu, do 5 minut. Rozmowy mają 15 minut zamiast 45 sekund.
- OpenAI przyjmuje pliki do 25 MB, czyli ok. 27 minut dyktowania. Dłuższe nie jest wysyłane, a Whisperio o tym mówi.
- Rozmowy zajmują mniej miejsca: ok. 14 MB za godzinę zamiast 55.
- „Pasted” i „Saved” pojawiają się tylko wtedy, gdy to prawda. Jeśli schowek albo plik zajmuje inny program, Whisperio o tym mówi.
- Na Windows nic nie jest wklejane w pole hasła, które zgłasza system. Nie dotyczy to przeglądarek.

## Zmienione

- Usage liczy prawdziwą długość nagrania. Wcześniej większość dyktowań liczyła się jako ok. cztery razy dłuższa i tyle samo
  droższa. Stare liczby zostają, ale można je wyzerować w Usage.
- Command Mode nie ma skrótu, dopóki go nie wybierzesz. Po aktualizacji Twój zostaje.
- Pojedyncze litery i skróty takie jak Ctrl+C nie mogą już być skrótami globalnymi.
- Na Linuksie tekst wkleja się w popularnych terminalach. „Hold to talk” zniknęło tam, bo nigdy nie działało.
- Ikona to teraz turkusowy duch z aplikacji na iPhone'a. Windows może pokazywać starą do wylogowania i ponownego zalogowania.

Wszystkie zmiany: `desktop/CHANGELOG.md` (po angielsku)
