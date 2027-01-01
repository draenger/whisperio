<p align="center">
  <img src="desktop/icons/whisperio.png" alt="Whisperio" width="96" />
</p>

<h1 align="center">Whisperio</h1>

<p align="center">
  Naciśnij skrót, powiedz, co chcesz napisać, a tekst pojawi się w programie, którego używasz.<br>
  Dyktowanie na Windows, macOS i Linux, z własnym kluczem AI albo modelem na własnym komputerze.
</p>

<p align="center">
  <a href="https://github.com/draenger/whisperio/releases/latest">Pobierz</a> &middot;
  <a href="https://whisperio.danielkasprzyk.com">Strona</a> &middot;
  <a href="README.md">English</a>
</p>

<p align="center">
  <img src="docs/assets/screenshots/overlay.png" alt="Mały pasek nagrywania: nazwa mikrofonu, poziom dźwięku, czas i znacznik pracy na urządzeniu" width="420" />
</p>

![Ustawienia: lista dostawców rozpoznawania mowy w kolejności, na początku model lokalny](docs/assets/screenshots/providers.png)

![Nagrania: wyszukiwarka, notatnik z dzisiejszą stroną, tydzień w liczbach i lista](docs/assets/screenshots/recordings.png)

<sub>Zrzuty z działającej aplikacji na komputer (następna wersja, Linux) z przykładowymi danymi. Aplikacja na komputer jest po angielsku.</sub>

<!-- Usunąć przy wydaniu następnej wersji na komputer. -->
> Ten opis dotyczy następnej wersji, która jeszcze nie wyszła. Do pobrania jest teraz starsza, więc części opisanych tu rzeczy w niej nie ma.

## Co robi

- Jeden skrót zaczyna i kończy nagrywanie, a tekst wkleja się tam, gdzie masz kursor. Na Windows może zamiast tego trafić do okna, w którym zaczęto mówić. Drugi skrót może też nacisnąć Enter.
- Wybierasz, kto przetwarza Twój głos: OpenAI, ElevenLabs, Groq, Deepgram, AssemblyAI, Mistral, Replicate albo własny serwer zgodny z OpenAI. Ustawiasz kolejność: gdy jeden zawiedzie, aplikacja próbuje następnego.
- Z modelem lokalnym działa bez internetu. Na Windows aplikacja sama pobiera i uruchamia whisper.cpp, a na macOS i Linux wskazujesz serwer, który masz włączony.
- Model AI może wygładzić transkrypcję albo przerobić skopiowany tekst, gdy powiesz jak. Gdy wygładzanie się nie uda, zostaje surowa transkrypcja.
- Historia zostaje na Twoim komputerze. Możesz ją przeszukiwać, odsłuchiwać nagrania, dzielić je na kategorie, zapisać dzień do pliku i włączyć szyfrowanie. Aplikacja może też kasować stare nagrania po wybranym przez Ciebie czasie.
- Notatnik ma stronę na każdy dzień, obok tego, co podyktujesz. Na Twoją prośbę dostawca AI napisze podsumowanie dnia albo tygodnia.
- Nie ma konta ani telemetrii. Nagranie trafia tylko do wybranego dostawcy. Aplikacja sprawdza też aktualizacje na GitHubie (`github.com` oraz `release-assets.githubusercontent.com`, gdzie GitHub trzyma pliki); można to wyłączyć.

W repozytorium są też dwie aplikacje mobilne: [`mobile/`](mobile/) (iPhone, iPad, Apple Watch i natywna aplikacja na Maca, w Swift) oraz [`android/`](android/) (Kotlin, z własną klawiaturą do dyktowania). Nie ma ich jeszcze w sklepach, ale można je zbudować z kodu.

## Instalacja

Pobierz plik z [Releases](https://github.com/draenger/whisperio/releases/latest), otwórz ustawienia z ikony w zasobniku i dodaj klucz albo model lokalny.

| System | Plik | Warto wiedzieć |
|---|---|---|
| Windows 10/11, 64-bit | `Whisperio-Setup-….exe` | Bez podpisu publicznego urzędu certyfikacji, więc SmartScreen może ostrzec |
| macOS | `.dmg` (`arm64` dla Apple Silicon) | Wklejanie wymaga zgody na Dostępność |
| Linux, 64-bit | `.AppImage` lub `.deb` | Wklejanie wymaga `xdotool`; bez niego tekst zostaje w schowku |

Nie każde wydanie ma pliki dla wszystkich trzech systemów. Jeśli w najnowszym brakuje Twojego, zajrzyj do [wcześniejszych wydań](https://github.com/draenger/whisperio/releases).

## Uruchomienie z kodu

Potrzebny jest [Node.js](https://nodejs.org/) 22, ta sama wersja co w CI.

```bash
git clone https://github.com/draenger/whisperio.git
cd whisperio/desktop
npm ci
npm run dev
```

Nie masz Node.js? `bash desktop/start.sh` (macOS, Linux) albo `powershell -ExecutionPolicy Bypass -File desktop/start.ps1` (Windows) pobierze go do folderu projektu i uruchomi aplikację.

```bash
npm run typecheck       # TypeScript: proces główny i okna
npm run test:coverage   # testy jednostkowe; błąd, gdy pokrycie spadnie poniżej progów
npm run test:e2e        # klika prawdziwą aplikację (na serwerze z Linuksem: xvfb-run -a npm run test:e2e)
npm run build:linux     # instalator; są też build:win i build:mac
```

Logika Androida, bez Android SDK (wymaga JDK 21): `cd android && ./gradlew --configure-on-demand :core:test`

## Architektura

Schemat jest w [angielskim README](README.md#architecture). W skrócie: okna tylko rysują i nagrywają, a wszystko, co dotyka kluczy, plików albo sieci, dzieje się w procesie głównym. Szczegóły: [docs/architecture.md](docs/architecture.md) (po angielsku).

## Decyzje i kompromisy

| Decyzja | Dlaczego | Jaki jest koszt |
|---|---|---|
| Electron | Jeden kod na trzy systemy i silnik przeglądarki, który umie nagrywać dźwięk | Duży plik do pobrania i więcej pamięci niż w aplikacji natywnej |
| Własny klucz użytkownika | Nagrania nigdy nie przechodzą przez nasz serwer, a za usługę płacisz bezpośrednio dostawcy | Najpierw trzeba skonfigurować dostawcę |
| Lista dostawców w kolejności | Awaria jednego nie zatrzymuje pracy | Każdy ma własne limity i formaty dźwięku |
| Klucze tylko w bezpiecznym magazynie systemu | Wpisany klucz nigdy nie trafia na dysk jawnym tekstem | Na Linuksie bez magazynu kluczy działają do zamknięcia aplikacji. Klucze zapisane jawnie przez bardzo starą wersję zostają tak, dopóki magazyn nie jest dostępny |
| Wklejanie przez schowek i symulowany skrót | Działa prawie w każdym programie | Zawartość schowka jest zastępowana, chyba że włączysz jej przywracanie |
| Każda sesja ma swój numer | Spóźniony tekst jest odrzucany, a nie wklejany do złego okna | Więcej stanów do przetestowania |
| Stałe sumy kontrolne wbudowanych modeli | Podmieniony plik jest odrzucany | Przy modelu z własnego linku można porównać dopiero kolejne pobrania z pierwszym |
| Linux działa przez X11 | Wymagają tego skróty globalne i pasek zawsze na wierzchu | Na Wayland potrzebny jest XWayland, a `xdotool` może nie sięgnąć okien Wayland |

### Bezpieczeństwo

Okna działają w piaskownicy, z izolacją kontekstu i bez Node.js. Mikrofonu i procesu głównego mogą używać tylko strony dostarczone z aplikacją, a każde takie wywołanie jest sprawdzane. Okna nie wczytują niczego z internetu, także czcionek. Spakowanej aplikacji nie da się uruchomić jako zwykłego Node.js. Zgłaszanie problemów: [SECURITY.md](SECURITY.md).

### Znane ograniczenia

- Nagrywanie dźwięku systemu (na przykład spotkania) zależy od systemu operacyjnego i nie ma testu automatycznego.
- Samo wklejanie do innych programów sprawdzamy ręcznie na każdym systemie. Test automatyczny obejmuje wszystko, co jest wcześniej.
- Progi pokrycia dotyczą logiki. Konfiguracja okien, most preload i komponenty React są z nich wyłączone, a testy klikające sprawdzają je tylko częściowo.

## Co sprawdza CI

Każdy push gałęzi i każda zmiana w `main` uruchamia kontrolę typów, testy jednostkowe z progami pokrycia i testy klikające prawdziwą aplikację ([pr-ci.yml](.github/workflows/pr-ci.yml)) oraz testy rdzenia Androida. Proces wydania ([build.yml](.github/workflows/build.yml)) powtarza kontrole aplikacji na komputer i buduje instalatory tylko wtedy, gdy przejdą. Testy aplikacji na iPhone'a uruchamia się ręcznie na Macu, nie w CI.

## Licencja

**[PolyForm Noncommercial License 1.0.0](LICENSE.md)**. Kod jest publiczny, ale to **nie jest open source**: możesz go czytać, uruchamiać, zmieniać i udostępniać tylko w celach niekomercyjnych. W sprawie licencji komercyjnej napisz do opiekuna projektu.

Nazwa i logo Whisperio są znakami towarowymi i ta licencja ich nie obejmuje, zobacz [TRADEMARKS.md](TRADEMARKS.md). Informacje o dołączonych pracach innych autorów: [desktop/THIRD_PARTY_NOTICES.md](desktop/THIRD_PARTY_NOTICES.md).
