# What's new: draft for the next iOS version

Copy into `whatsNew` of `en-US.json` and `pl.json` when the version is prepared. Nothing reads this file.

## English

- Self-hosted now works without agreeing to cloud transcription. If you picked it as your engine, your audio is sent to
  the address you entered. Before, without that agreement, Apple Speech transcribed instead and the app did not say so.
- The app shows where your audio goes before you record, and each new note remembers where it went. For older notes made
  on the device it says "Not known".
- If you change the OpenAI address, the saved key is not sent to the new one. Enter the key for that address.
- The agreement to cloud transcription names every provider it covers.

## Polski

- Własny serwer (Self-hosted) działa teraz bez zgody na transkrypcję w chmurze. Jeśli to on jest wybranym silnikiem, dźwięk
  trafia pod wpisany przez Ciebie adres. Wcześniej bez tej zgody rozpoznawał Apple, a aplikacja o tym nie mówiła.
- Aplikacja pokazuje przed nagraniem, dokąd trafi dźwięk, a każda nowa notatka pamięta, dokąd trafił. Przy starszych
  notatkach rozpoznanych na urządzeniu jest napis „Not known” (nie wiadomo).
- Po zmianie adresu OpenAI zapisany klucz nie jest wysyłany pod nowy adres. Trzeba wpisać klucz dla tego adresu.
- Zgoda na transkrypcję w chmurze wymienia wszystkich dostawców, których obejmuje.
