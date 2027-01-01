# Whisperio v1.6.2: rozmowy trafiają tylko do włączonych dostawców

Platformy: **Windows** i **Linux**. Wersja na macOS pojawi się osobno.

## Co było nie tak

W wersjach 1.5.0, 1.5.1 i 1.6.0 przycisk **New Conversation** patrzył tylko na to, które klucze API są zapisane.
Nagranie mogło trafić do ElevenLabs, OpenAI, Deepgram albo AssemblyAI, nawet jeśli ten dostawca był wyłączony.
Zwykłego dyktowania to nie dotyczyło.

Te same wersje miały drugi błąd, w czyszczeniu tekstu przez AI i w Command Mode. Gdy dostawcą AI nie był OpenAI, tylko na
przykład lokalny model, a ten nie odpowiadał, aplikacja po cichu próbowała jeszcze raz i wysyłała tekst razem z zapisanym
kluczem OpenAI pod adres z pola „AI Base URL”. Działo się tak, gdy był to adres na Twoim komputerze lub w sieci lokalnej.

## Co się zmienia

- Rozmowa trafia do pierwszego dostawcy z Twojej listy, który rozróżnia mówiące osoby i ma klucz.
- Jeśli żaden taki dostawca nie jest włączony, nic nie jest wysyłane. Przycisk jest nieaktywny, a aplikacja mówi, co włączyć.
- Jeśli wyłączysz dostawcę w trakcie nagrywania, nie dostanie on tego nagrania. Jeśli żaden inny odpowiedni dostawca nie
  jest włączony, nic nie jest wysyłane, a nagranie zostaje w Recordings.
- Przy innym dostawcy AI klucz OpenAI nie idzie już pod ten adres. Jeśli ktoś sam wybrał OpenAI i wpisał inny adres, klucz
  nadal tam trafia.
- Jeśli lokalny model potrzebuje ponad 1,5 sekundy, żeby odpowiedzieć na pierwsze sprawdzenie, czyszczenie przez AI
  zostawia tekst bez zmian. Wcześniej druga próba mogła to ukryć.

Jeśli masz zapisany klucz dostawcy, który był wyłączony, i nagrywałeś lub nagrywałaś rozmowy, ten dostawca mógł je
dostać. Może to być widoczne na Twoim koncie u tego dostawcy.

Jeśli serwer pod adresem z „AI Base URL” prowadzi ktoś inny, wymień klucz OpenAI. Ten serwer mógł go dostać.

Ustawienia, historia i klucze zostają bez zmian.
