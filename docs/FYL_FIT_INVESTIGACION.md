# FYL Fit — Investigación y fundamentos

Fecha: 11 de diciembre de 2026. Documento de referencia, no especificación normativa certificada.

> **Nota de revisión V2.2 (2026-12-11):** documento histórico preservado. La norma operativa vigente del analizador admin es V2.2 (fuente única + aritmética en mm). Este texto sigue siendo útil como investigación; no usar la fórmula `floor((pie−C)/(2/3)+0.5)` para empates −2,5. Ver `docs/FYL-Obsidian/79-TALLES-FYL-V2.2-NORMALIZACION-2026-12-11.md`.

## 1. Problema y decisión comercial
FYL compra a múltiples fabricantes, nacionales e importados. Un mismo número puede representar distintos largos y ajustes. El objetivo es conservar el número original de inventario, medir el producto y asociar una guía de largo del pie. En una etapa posterior se comunicarán recomendaciones al comprador, sin renumerar variantes. La procedencia de una horma no puede inferirse de una sola longitud.

## 2. Normativa y sistemas de numeración
- [IRAM 8604 — Cámara de la Industria del Calzado](https://www.calzadoargentino.org.ar/comercio-exterior/sistema-de-numeracion-de-calzado-norma-iram-8604/): referencia técnica argentina. La tabla íntegra no pudo recuperarse en esta verificación; no presentar las tablas FYL como reproducción certificada de IRAM.
- [Resolución 465/2018, texto actualizado, art. 6](https://www.argentina.gob.ar/normativa/nacional/resoluci%C3%B3n-465-2018-313307/actualizacion): establece la indicación del tamaño AR conforme a IRAM 8604, con largo del pie como referencia. [Resolución 316/2021](https://www.boletinoficial.gob.ar/detalleAviso/primera/242809/20210409) documenta la incorporación de ese criterio. Conservar números internos no elimina obligaciones de rotulado aplicables; revisar cumplimiento por separado antes de alterar información pública.
- [ISO 19407:2023](https://www.iso.org/standard/83106.html): conversiones basadas en largo del pie entre sistemas como EUR, UK, USA y Mondopoint. Su resumen no establece una conversión universal EUR–ARG o BRA–ARG.
- [ISO 19410-1:2022](https://www.iso.org/standard/81281.html): método de medición interna de longitud; excluye calzado abierto de talón y puntera, como sandalias.
- El punto de París equivale a 2/3 cm. Una progresión teórica no garantiza que una base comercial crezca exactamente esa cantidad.
- La referencia comercial FYL (35 = 22 cm de pie) no equivale necesariamente a la numeración AR normativa. No confundir ambas.

## 3. Evidencia comercial argentina
[Mousse Calzados, guía PDF](https://files.moussecalzados.com.ar/pdf/guia-talles.pdf), página 1, inspeccionada visualmente: etiqueta de ejemplo 35 BRA / 6 USA / 37 EUR / 36 MER-RUS, identificando 36 como argentino comercial. Es exactamente la combinación internacional observada en la sandalia FYL. La etiqueta no demuestra el largo del pie ni el calce de otro modelo.

[Havaianas Argentina](https://havaianas.com.ar/pages/size-guide): ejemplo de talle combinado BRA 35/36 = ARG 36/37, rango publicado 22,2–23,6 cm. La numeración brasileña impresa no tiene el mismo sentido de desplazamiento que la europea: BRA 35 → ARG comercial 36; EUR 37 → ARG comercial 36 en el ejemplo Mousse.

[Grimoldi](https://www.grimoldi.com/calzadomujer/): guía femenina con 36 = 22,5 cm. Compatible con el ejemplo de la persona de referencia FYL.

[Pampa Shop](https://www.pampashop.com.ar/guia-de-talles/): publica talles argentinos y guías por marca. Ejemplo de valores publicados en su columna CM (no asumir que toda columna de una tienda mide lo mismo sin comprobar su método):

| ARG | Modare (BRA) | Modare CM | Ipanema mujer CM | Pegada mujer CM |
|---|---|---:|---:|---:|
|35|34|22,5|22,5|22|
|36|35|23|23|22,5|
|37|36|23,5|24|23|
|38|37|24,5|25|24|
|39|38|25|26|24,5|
|40|39|26|26,5|25|
|41|40|27|—|—|

Conclusión: el desplazamiento comercial de un número es una buena hipótesis operativa para los importados rotulados en EUR observados por FYL, no una ley universal. BRA, EUR y USA deben conservar su significado si se conocen. Si no se conocen, registrar solamente compatibilidad dimensional.

## 4. Grandes tiendas y tecnologías
| Caso | Práctica | Aplicación futura a FYL |
|---|---|---|
| [Nike](https://www.nike.com/size-fit/unisex-footwear-womens-based) | Distingue CM impreso y largo real del pie; usa el pie mayor | Separar unidades y origen de cada dato |
| [Zalando](https://corporate.zalando.de/en/about-us/what-we-do/how-zalando-leverages-technology-help-customers-find-right-size) | Combina medidas de marca, devoluciones y modelos que prueban prendas/calzado | Corroboración física y alertas por producto más adelante |
| [Zappos, ejemplo Taos](https://www.zappos.com/product/review/8783611) y [French Sole](https://www.zappos.com/product/review/7658376) | Encuestas de largo y ancho percibidos por modelo | Registrar opiniones sin sustituir mediciones |
| [Birkenstock](https://www.birkenstock.in/pages/fit-guide) | Aproximadamente 5 mm detrás del talón y 10 mm delante en su guía | La diferencia total de 1,4 cm puede ser plausible en ciertas sandalias, no universal |
| [Crocs](https://www.crocs.com/c/footwear) | Ajustes roomy, relaxed, standard | Distinguir amplitud y diseño de la numeración |
| [Volumental](https://volumental.com/volumental-omnichannel) | Escaneos y recomendación específica por modelo, ancho y empeine | La longitud no basta para conocer el calce |
| [True Fit](https://www.truefit.com/) / [Sizebay](https://sizebay.com/) | Soluciones comerciales de recomendación de talles | Ideas de personalización futura, no dependencias de esta fase |
| [Mercado Libre API](https://developers.mercadolibre.com.ar/es_ar/guias-de-talles) | Guías STANDARD, BRAND y SPECIFIC; atributos FOOT_LENGTH y rangos | Mantener interoperabilidad futura; no editar publicaciones ahora |

## 5. Investigación y experiencias de usuarios
- [Guess your size: A hybrid model for footwear size recommendation](https://www.sciencedirect.com/science/article/pii/S1474034617302367): estudia formas tridimensionales de pies, hormas y preferencias; confirma que el calce depende de múltiples dimensiones. No se toman porcentajes de precisión de la conversación anterior como métricas verificadas sin revisar el estudio completo.
- [Volumental: discrepancias de talles](https://volumental.zendesk.com/hc/en-us/articles/15662332148636-Why-Sizing-Discrepancies-Exist): variación entre modelos y marcas.
- [Reddit TallGirls](https://www.reddit.com/r/TallGirls/comments/1mru7gi/anyone_else_think_the_euus_shoe_size_conversion/) y [RunningShoeGeeks](https://www.reddit.com/r/RunningShoeGeeks/comments/16dpjsk): compradores reportan inconsistencias de equivalencias y buscan marcas conocidas y medidas físicas. Evidencia anecdótica, no normativa.
- No se dispone de los algoritmos internos completos de las cadenas. No se encontró fundamento para una holgura única universal.

## 6. Observaciones físicas FYL (datos aportados en conversaciones)
| Producto | Talle impreso | Medida cm | Observación |
|---|---:|---:|---|
| Zapatilla |37|24,0|Calce normal informado |
| Sandalia |38|25,5|Prueba en persona que usa 38: calce normal; pie no medido |
| Misma sandalia |39|26,0|No se confirmó prueba de ese número |
| Sandalia importada |37 EUR / 35 BRA / 6 USA|22,5|Equivalencia nominal 36 según ejemplo comercial; prueba pendiente |
| Sandalia de base compartida |36|24,7|Vendida sin reclamos según FYL |
| Calzado chico |39|24,0|Tipo no confirmado originalmente |
| Calzado chico |36|22,0|Tipo no confirmado originalmente |
| Calzado chico |41|24,5|Equivalencia aproximada 39 reportada; requiere revisar método |
| Persona de referencia |36 habitual|22,5 de pie|No equivale a una medición de base |

El caso importado evidencia un conflicto: con descuento abierto de 1,4 cm, 22,5 de base implica 21,1 de pie, no 22,7. No debe maquillarse el resultado para que coincida con la etiqueta. Revisar método, posición de las tiras y prueba física. Una base no puede atribuir origen geográfico. Una sola prueba no valida la curva completa.

## 7. Protocolo de medición y hoja de ruta
Medir en cm con precisión de 1 mm: cerrado, longitud interna efectiva; abierto, superficie real de apoyo sin bordes decorativos. No confundir suela externa, plantilla extraíble y espacio efectivo. Registrar talla impresa, tipo, medida, método, proveedor cuando exista y numeración declarada si consta. Bases compartidas y discrepancias requieren revisión. Medir dos talles si cambia la progresión.

Etapa actual: normalizar tablas y analizador existente; mantener A/B/C/D, priorizar B y A como diferencias negativas; C como referencia; D como diferencia positiva. Sin PDP, cambios de stock, etiquetas o integraciones. Etapas futuras: prueba de modelo con pie y talle habitual conocidos, biblioteca de hormas, retroalimentación de revendedoras, recomendaciones en PDP. La prueba física debe identificar el talle que efectivamente queda bien; decir solo “chico” no determina cuántos números.

Consultar el documento de instrucciones para Cursor para valores, fórmulas y condiciones de aceptación.
