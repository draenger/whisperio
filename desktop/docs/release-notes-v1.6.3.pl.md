# Whisperio v1.6.3: modele, które dalej działają

Platformy: **Windows** i **Linux**. Wersja na macOS pojawi się osobno.

OpenAI wyłącza modele, których używał Whisperio. Bez tej aktualizacji **czyszczenie tekstu przez AI i Command Mode
z OpenAI przestaną działać 14 stycznia 2027, a dyktowanie przez OpenAI 26 lutego 2027**.

- Czyszczenie przez AI i Command Mode używają teraz GPT-6 Luna. Jeśli był wybrany model, który znika, aplikacja sama
  przeszła na ten nowy.
- Dyktowanie używa teraz `gpt-transcribe`.
- **Rozmowy:** od 26 lutego OpenAI nie ma już modelu, który rozróżnia mówiące osoby. Włącz do nich w Providers ElevenLabs,
  Deepgram albo AssemblyAI. Whisperio nigdy sam nie wysyła rozmowy do innego dostawcy.
- Do tego czasu rozmowy dłuższe niż 30 sekund działają z OpenAI. Wcześniej je odrzucał, bo aplikacja nie wysyłała
  ustawienia, którego OpenAI wymaga.
- Gdy AI przerwie w połowie albo odmówi, zostaje Twój tekst. Połowa odpowiedzi już go nie zastąpi.

Według cennika OpenAI oba nowe modele są tańsze od domyślnych, które zastępują.

## Inni dostawcy

- **Anthropic:** jeśli żaden model nie był wybrany, czyszczenie przez AI zostawiało tekst bez zmian, bo aplikacja prosiła
  o model, którego już nie ma. Teraz używa Claude Haiku 5.5. Claude Sonnet 5 i Opus 4.8 też znów działają.
- **Mistral:** dyktowanie używa modelu Voxtral Mini Transcribe 3.
- **AssemblyAI:** przy automatycznym wykrywaniu języka języki, których nie zna najnowszy model, znów rozpoznaje starszy.

## Klucze API

- Zapisany klucz, którego przez chwilę nie dało się odczytać, mógł zostać skasowany przy następnej zmianie w ustawieniach.
  To już się nie zdarza, a ustawienia mówią, że klucza nie da się odczytać.

## Prywatność

- Gdy pliku ustawień nie dało się odczytać, był uszkodzony albo skasowany, Whisperio mogło wysłać dźwięk lub tekst do
  OpenAI, jeśli klucz OpenAI był zapisany, mimo że wybrany był inny dostawca. Teraz trzyma się ustawień, które odczytało
  ostatnio. Jeśli ich nie ma, nic nie wysyła i mówi dlaczego.
- Pasek nagrywania pokazywał „on-device”, choć dźwięk mógł pójść do dostawcy w chmurze, gdy model lokalny zawiódł, albo na
  Twój serwer pod innym adresem. Teraz pokazuje to tylko wtedy, gdy dźwięk nie może opuścić tego komputera.

## Skrót

- Skrót naciśnięty, gdy Whisperio jeszcze zamieniało mowę na tekst, kasował ten tekst. Teraz najpierw pyta, a dopiero
  drugie naciśnięcie w ciągu trzech sekund anuluje. Podwójne stuknięcie i przytrzymany klawisz liczą się jako jedno.
- Po anulowaniu tekst albo odpowiedź Command Mode mogły się jeszcze wkleić. Teraz się nie wklejają.

Ustawienia, historia i klucze zostają bez zmian.
