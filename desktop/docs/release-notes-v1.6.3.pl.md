# Whisperio v1.6.3: gotowy na nowe modele OpenAI

Platformy: **Windows** i **Linux**. Wersja na macOS pojawi się osobno.

OpenAI wyłącza modele, których używał Whisperio. Bez tej aktualizacji **czyszczenie tekstu przez AI i Command Mode
z OpenAI przestaną działać 14 stycznia 2027, a dyktowanie przez OpenAI 26 lutego 2027**. Jeśli nie używasz OpenAI, nic się
nie zmienia.

- Czyszczenie przez AI i Command Mode używają teraz GPT-6 Luna. Jeśli był wybrany model, który znika, aplikacja sama
  przeszła na ten nowy.
- Dyktowanie używa teraz `gpt-transcribe`.
- **Rozmowy:** od 26 lutego OpenAI nie ma już modelu, który rozróżnia mówiące osoby. Włącz do nich w Providers ElevenLabs,
  Deepgram albo AssemblyAI. Whisperio nigdy sam nie wysyła rozmowy do innego dostawcy.

Według cennika OpenAI oba nowe modele są tańsze od domyślnych, które zastępują. Ustawienia, historia i klucze zostają bez
zmian.
