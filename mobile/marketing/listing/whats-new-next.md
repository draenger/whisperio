# What's new: draft for the next iOS version

Copy into `whatsNew` of `en-US.json` and `pl.json` when the version is prepared. Nothing reads this file.

## English

- Self-hosted now works without agreeing to cloud transcription. If you picked it as your engine, your audio is sent to
  the address you entered. Before, without that agreement, Apple Speech transcribed instead and the app did not say so.
- The app shows where your audio goes before you record, and each new note remembers where it went. For older notes made
  on the device it says "Not known".
- If you change the OpenAI address, the saved key is not sent to the new one. Enter the key for that address.
- Deleting a note now deletes its audio too, on every device that gets the deletion over iCloud, and the day summary made
  from it. Before, the audio file stayed on the device. "Erase all data" also clears the keyboard and the widgets.
- Audio left behind by older versions: the app shows how much there is and asks whether to delete it.
- Auto-delete works on iPad and Mac too, where the switch did nothing before. The first time it says how many notes it
  would delete and asks.
- If a copy of a deleted note is on your GitHub, the app says that it stays there.
- The agreement to cloud transcription names every provider it covers.

## Polski

- Własny serwer (Self-hosted) działa teraz bez zgody na transkrypcję w chmurze. Jeśli to on jest wybranym silnikiem, dźwięk
  trafia pod wpisany przez Ciebie adres. Wcześniej bez tej zgody rozpoznawał Apple, a aplikacja o tym nie mówiła.
- Aplikacja pokazuje przed nagraniem, dokąd trafi dźwięk, a każda nowa notatka pamięta, dokąd trafił. Przy starszych
  notatkach rozpoznanych na urządzeniu jest napis „Not known” (nie wiadomo).
- Po zmianie adresu OpenAI zapisany klucz nie jest wysyłany pod nowy adres. Trzeba wpisać klucz dla tego adresu.
- Skasowanie notatki usuwa teraz także jej dźwięk, również na urządzeniach, do których kasowanie dociera przez iCloud, oraz
  podsumowanie dnia, które z niej powstało. Wcześniej plik z dźwiękiem zostawał. „Erase all data” czyści też klawiaturę
  i widżety.
- Dźwięk pozostawiony przez starsze wersje: aplikacja pokazuje, ile go jest, i pyta, czy skasować.
- Automatyczne kasowanie działa też na iPadzie i Macu, gdzie przełącznik dotąd nic nie robił. Za pierwszym razem aplikacja
  mówi, ile notatek skasuje, i pyta.
- Jeśli kopia skasowanej notatki jest na Twoim GitHubie, aplikacja mówi, że tam zostaje.
- Zgoda na transkrypcję w chmurze wymienia wszystkich dostawców, których obejmuje.
