# Investire

Tracker de portafolios **100% local**: todo queda en tu navegador. Sin cuentas,
sin servidor, sin analítica.

- **Live:** https://investire.gu2.dev

## Qué hace

- **Varias carteras** (por broker, banco, billetera o propósito), vistas de a una
  o combinadas.
- **Tres monedas a la vez**: cada valor se muestra en pesos, dólar MEP y dólar
  CCL simultáneamente. Nada de elegir la moneda antes de mirar.
- **Costo en la moneda correcta**: cada operación guarda el MEP y el CCL de su
  fecha (se completa solo con el histórico de ArgentinaDatos), así que la
  ganancia en dólares no se infla con la devaluación.
- **Instrumentos argentinos y del exterior**: CEDEARs (con ratio y acciones
  subyacentes), acciones locales y de EE.UU., bonos, ONs y letras (precio cada
  100 VN), opciones (compradas y vendidas, ×100), cripto, **oro físico**
  (monedas y lingotes, por peso y ley) y **efectivo** en bancos y billeteras.
- **Ganancia/pérdida por activo** con barras, en valor y en %.
- **Comisiones** configurables por cartera (%, mínimo, por contrato, derechos de
  mercado, IVA), calculadas solas en cada operación, o deducidas del neto del
  boleto. Muestra la comisión efectiva que te cobró cada broker.
- **Agenda de cobros**: dividendos, cupones y amortizaciones de bonos y ONs,
  vencimientos de letras y de opciones; al marcarlos cobrados quedan
  registrados.
- **Reporte anual** al 31/12: compras, ventas con resultado, cobros, altas y
  bajas, tenencia valuada, ganancia realizada y no realizada. Exporta CSV e
  imprime a PDF.
- **Respaldo** en JSON (exportar / restaurar).

## Cotizaciones y privacidad

Lo único que la página trae de internet son cotizaciones públicas. Nunca envía
tus datos: además, la política de seguridad (CSP) de la página bloquea
cualquier conexión que no sea a estas fuentes.

| Fuente | Para qué |
|---|---|
| [DolarApi](https://dolarapi.com) | MEP, CCL, oficial, blue |
| [Data912](https://data912.com) | CEDEARs, acciones, bonos, ONs, letras (BYMA) y acciones de EE.UU. |
| [CoinGecko](https://www.coingecko.com) | Cripto |
| [Gold-API](https://gold-api.com) | Onza de oro |
| [ArgentinaDatos](https://argentinadatos.com) | MEP y CCL históricos |

Se puede actualizar al abrir, cada N minutos, o nunca (**modo 100% offline**:
los precios y el tipo de cambio se cargan a mano). Cada fuente se puede apagar.

## Desarrollo

Sin frameworks. `src/core/` es lógica pura (testeable en Node), `src/ui/` la
interfaz.

```bash
npm install
npm run dev        # http://localhost:5180 (sirve los módulos sin compilar)
npm test           # tests de la lógica contable
npm run build      # dist/index.html: un solo archivo con todo adentro
```

## Licencia

Copyright © 2026 Gatunox. [GNU AGPL v3](LICENSE) o posterior: podés usarlo,
estudiarlo, modificarlo y compartirlo, pero si distribuís o publicás una
versión modificada (incluso como servicio web) tenés que publicar su código
bajo la misma licencia. Sin garantía.

Informativo: no es asesoramiento financiero ni impositivo.
