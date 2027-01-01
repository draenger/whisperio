# Whisperio v1.8.0: poprawiaj teksty i nie trać ich

Platformy: **Windows** i **Linux**. Wersja na macOS pojawi się osobno.

Możesz teraz poprawić to, co powstało z nagrania, a brak miejsca nie zabiera już tekstów.

## Przeczytaj, zanim wrócisz do starszej wersji

Gdy nagrania zajmują ponad 2 GB, wersje 1.7.0 i 1.6 przy najbliższym nagraniu kasują najstarsze w całości, razem z tekstem.
Wersja 1.8.0 kasuje tylko dźwięk. Dlatego przed powrotem skopiuj folder `recordings`. Na Windows jest w `%APPDATA%\whisperio`,
na Linuksie w folderze Whisperio w `~/.config`. Ile miejsca zajmują nagrania, widać w Settings, Audio.

## Nowe

- „Edit text” w szczegółach nagrania. Pierwotny tekst zostaje i jest o jedno kliknięcie dalej. Rozmowę poprawia się
  wypowiedź po wypowiedzi.
- Dyktowanie może skończyć się samo po 3, 5, 10 lub 30 sekundach ciszy. Jest to wyłączone, dopóki nie wybierzesz czasu
  w Settings, Audio. Pasek uprzedza dwie sekundy wcześniej i wystarczy słowo, żeby mówić dalej.
- Rozmowę można wstrzymać i wznowić. W przerwie nic się nie nagrywa.
- W Settings, Providers, Summaries napiszesz, co ma zawierać podsumowanie dnia lub tygodnia.

## Zmienione

- Gdy nagrania zajmują ponad 2 GB, kasowany jest tylko najstarszy dźwięk. Tekst zostaje. Dźwięk bez tekstu nigdy nie jest
  kasowany z tego powodu. Whisperio uprzedza co najmniej tydzień wcześniej i podaje datę.

Wszystkie zmiany: `desktop/CHANGELOG.md`
