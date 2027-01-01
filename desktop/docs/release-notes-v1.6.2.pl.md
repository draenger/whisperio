# Whisperio v1.6.2: rozmowy trafiają tylko do włączonych dostawców

Platformy: **Windows** i **Linux**. Wersja na macOS pojawi się osobno.

## Co było nie tak

W wersjach 1.5.0, 1.5.1 i 1.6.0 przycisk **New Conversation** patrzył tylko na to, które klucze API są zapisane.
Nagranie mogło trafić do ElevenLabs, OpenAI, Deepgram albo AssemblyAI, nawet jeśli ten dostawca był wyłączony.
Zwykłego dyktowania to nie dotyczyło.

## Co się zmienia

- Rozmowa trafia do pierwszego dostawcy z Twojej listy, który rozróżnia mówiące osoby i ma klucz.
- Jeśli żaden taki dostawca nie jest włączony, nic nie jest wysyłane. Przycisk jest nieaktywny, a aplikacja mówi, co włączyć.
- Jeśli wyłączysz dostawcę w trakcie nagrywania, też nic nie zostanie wysłane. Nagranie zostaje w Recordings.

Jeśli masz zapisany klucz dostawcy, który był wyłączony, i nagrywałeś lub nagrywałaś rozmowy, ten dostawca mógł je
dostać. Możesz to sprawdzić na swoim koncie u tego dostawcy.

Ustawienia, historia i klucze zostają bez zmian.
