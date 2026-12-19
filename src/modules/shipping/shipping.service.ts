import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { addBusinessDays } from "../../common/utils/business-days.util";
import { onlyDigits } from "../../common/utils/order-number.util";
import { itemsWeightGrams, packageFor, type ShippingItem } from "./packages";

export interface ShippingOption {
  method: "economico" | "expresso";
  label: string;
  priceCents: number;
  /** Transporte maximo em dias uteis, contado da postagem (vai para o pedido e para os e-mails) */
  estimatedDays: number;
  /** Prazo total em dias uteis: producao + transporte (o que o site mostra na cotacao) */
  minDays: number;
  maxDays: number;
  /** Data maxima prevista (YYYY-MM-DD), contando os dias uteis a partir de hoje */
  estimatedDeliveryDate: string | null;
  carrier: string;
  /** "melhorenvio" = cotacao real dos Correios pelo Melhor Envio; "tabela" = estimativa propria */
  source: "melhorenvio" | "tabela";
}

/** Producao sob demanda, em dias uteis, antes da postagem: somada ao prazo do transporte. */
export const PRODUCTION_DAYS = { min: 1, max: 1 };

/** Servicos dos Correios no Melhor Envio. */
const MELHOR_ENVIO_SERVICES: Record<number, ShippingOption["method"]> = { 1: "economico", 2: "expresso" };

const LABELS: Record<ShippingOption["method"], string> = {
  economico: "PAC — chega quando chegar",
  expresso: "SEDEX — ansiedade tem preço",
};

const CARRIERS: Record<ShippingOption["method"], string> = {
  economico: "Correios (PAC)",
  expresso: "Correios (SEDEX)",
};

/** Cotacoes iguais (mesmo CEP e mesmo carrinho) repetem muito: guarda por alguns minutos. */
const CACHE_TTL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 6000;
const BRT_OFFSET_MS = 3 * 60 * 60 * 1000;

interface MelhorEnvioQuote {
  id: number;
  price?: string;
  custom_price?: string;
  delivery_time?: number;
  custom_delivery_time?: number;
  delivery_range?: { min: number; max: number };
  custom_delivery_range?: { min: number; max: number };
  error?: string | null;
}

interface RegionRate {
  economico: { priceCents: number; days: number };
  expresso: { priceCents: number; days: number };
}

/**
 * Reserva quando o Melhor Envio nao esta configurado ou nao responde: frete estimado por
 * primeiro digito do CEP e peso, sem base em cotacao real. economico = PAC, expresso = SEDEX.
 * Os dias sao so o transporte, em dias uteis, contados da postagem.
 */
const RATES: Record<string, RegionRate> = {
  "0": { economico: { priceCents: 1490, days: 6 }, expresso: { priceCents: 2490, days: 2 } },
  "1": { economico: { priceCents: 1490, days: 7 }, expresso: { priceCents: 2490, days: 2 } },
  "2": { economico: { priceCents: 1790, days: 8 }, expresso: { priceCents: 2990, days: 3 } },
  "3": { economico: { priceCents: 1790, days: 8 }, expresso: { priceCents: 2990, days: 3 } },
  "4": { economico: { priceCents: 2290, days: 11 }, expresso: { priceCents: 3690, days: 4 } },
  "5": { economico: { priceCents: 2290, days: 12 }, expresso: { priceCents: 3690, days: 4 } },
  "6": { economico: { priceCents: 2690, days: 14 }, expresso: { priceCents: 4290, days: 5 } },
  "7": { economico: { priceCents: 2490, days: 11 }, expresso: { priceCents: 3990, days: 4 } },
  "8": { economico: { priceCents: 1890, days: 8 }, expresso: { priceCents: 3190, days: 3 } },
  "9": { economico: { priceCents: 1890, days: 9 }, expresso: { priceCents: 3190, days: 3 } },
};

/** Faixas de CEP dos Correios (5 primeiros digitos) -> UF. */
const CEP_RANGES: Array<[number, number, string]> = [
  [1000, 19999, "SP"],
  [20000, 28999, "RJ"],
  [29000, 29999, "ES"],
  [30000, 39999, "MG"],
  [40000, 48999, "BA"],
  [49000, 49999, "SE"],
  [50000, 56999, "PE"],
  [57000, 57999, "AL"],
  [58000, 58999, "PB"],
  [59000, 59999, "RN"],
  [60000, 63999, "CE"],
  [64000, 64999, "PI"],
  [65000, 65999, "MA"],
  [66000, 68899, "PA"],
  [68900, 68999, "AP"],
  [69000, 69299, "AM"],
  [69300, 69399, "RR"],
  [69400, 69899, "AM"],
  [69900, 69999, "AC"],
  [70000, 72799, "DF"],
  [72800, 72999, "GO"],
  [73000, 73699, "DF"],
  [73700, 76799, "GO"],
  [76800, 76999, "RO"],
  [77000, 77999, "TO"],
  [78000, 78899, "MT"],
  [79000, 79999, "MS"],
  [80000, 87999, "PR"],
  [88000, 89999, "SC"],
  [90000, 99999, "RS"],
];

export function stateFromZipCode(zipCode: string): string | null {
  const prefix = parseInt(onlyDigits(zipCode).slice(0, 5), 10);
  if (Number.isNaN(prefix)) return null;
  const range = CEP_RANGES.find(([min, max]) => prefix >= min && prefix <= max);
  return range ? range[2] : null;
}

/** Produtos de teste de pagamento (prisma/catalog.ts): frete gratis quando o carrinho so tem eles. */
const FREE_SHIPPING_TEST_SLUGS = new Set(["caneca-teste-de-pagamento"]);

@Injectable()
export class ShippingService {
  private readonly logger = new Logger(ShippingService.name);
  private readonly cache = new Map<string, { at: number; options: ShippingOption[] }>();

  constructor(private readonly config: ConfigService) {}

  get freeShippingThresholdCents(): number {
    return this.config.get<number>(
      "business.freeShippingThresholdCents",
      50000,
    );
  }

  /** Cota o frete: Melhor Envio (Correios) quando configurado, senao a tabela de reserva. */
  async quote(
    zipCodeRaw: string,
    items: ShippingItem[],
    subtotalCents = 0,
  ): Promise<ShippingOption[]> {
    const zipCode = onlyDigits(zipCodeRaw);
    if (zipCode.length !== 8) {
      throw new BadRequestException("CEP invalido. Precisa ter 8 digitos.");
    }

    const freeByThreshold =
      subtotalCents > 0 && subtotalCents >= this.freeShippingThresholdCents;
    const onlyTestProducts =
      items.length > 0 && items.every((i) => i.productSlug && FREE_SHIPPING_TEST_SLUGS.has(i.productSlug));

    const options = (await this.quoteMelhorEnvio(zipCode, items)) ?? this.quoteTable(zipCode, itemsWeightGrams(items));

    // Frete gratis acima do limite vale para a opcao mais barata (a loja absorve o custo)
    const cheapest = options.reduce((min, o) => (o.priceCents < min.priceCents ? o : min), options[0]);
    return options.map((o) =>
      onlyTestProducts || (freeByThreshold && o === cheapest) ? { ...o, priceCents: 0 } : o,
    );
  }

  async resolveOption(
    zipCode: string,
    items: ShippingItem[],
    subtotalCents: number,
    method: string,
  ): Promise<ShippingOption> {
    const options = await this.quote(zipCode, items, subtotalCents);
    return options.find((o) => o.method === method) ?? options[0];
  }

  /** Prazo total (producao + transporte) e data prevista a partir do transporte em dias uteis. */
  private option(
    method: ShippingOption["method"],
    priceCents: number,
    transport: { min: number; max: number },
    source: ShippingOption["source"],
  ): ShippingOption {
    const maxDays = PRODUCTION_DAYS.max + transport.max;
    return {
      method,
      label: LABELS[method],
      carrier: CARRIERS[method],
      priceCents,
      estimatedDays: transport.max,
      minDays: PRODUCTION_DAYS.min + transport.min,
      maxDays,
      // Conta a partir do dia de hoje em Brasilia (UTC-3), nao do dia UTC
      estimatedDeliveryDate: addBusinessDays(new Date(Date.now() - BRT_OFFSET_MS), maxDays).toISOString().slice(0, 10),
      source,
    };
  }

  /** Cotacao real de PAC e SEDEX. Devolve null (e o site usa a tabela) se nao der para cotar. */
  private async quoteMelhorEnvio(zipCode: string, items: ShippingItem[]): Promise<ShippingOption[] | null> {
    const token = this.config.get<string>("melhorEnvio.token", "");
    const fromZip = this.config.get<string>("sender.zipCode", "");
    if (!token || fromZip.length !== 8 || !items.length) return null;

    const products = items.map((item, index) => {
      const pkg = packageFor(item.productSlug);
      return {
        id: `${item.productSlug ?? "item"}-${index}`,
        width: pkg.widthCm,
        height: pkg.heightCm,
        length: pkg.lengthCm,
        weight: pkg.weightGrams / 1000,
        insurance_value: item.unitPriceCents / 100,
        quantity: item.quantity,
      };
    });

    const body = {
      from: { postal_code: fromZip },
      to: { postal_code: zipCode },
      products,
      options: { receipt: false, own_hand: false },
      services: Object.keys(MELHOR_ENVIO_SERVICES).join(","),
    };

    const key = JSON.stringify(body);
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.options;

    const baseUrl = this.config.get<string>("melhorEnvio.baseUrl", "https://melhorenvio.com.br");
    const contactEmail = this.config.get<string>("melhorEnvio.contactEmail", "");

    try {
      const response = await fetch(`${baseUrl}/api/v2/me/shipment/calculate`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "User-Agent": `Roupa de Domingo (${contactEmail})`,
        },
        body: key,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        this.logger.warn(`Melhor Envio respondeu ${response.status}: ${(await response.text()).slice(0, 300)}`);
        return null;
      }

      const quotes = (await response.json()) as MelhorEnvioQuote[];
      const options: ShippingOption[] = [];
      for (const q of quotes) {
        const method = MELHOR_ENVIO_SERVICES[q.id];
        const price = Number(q.custom_price ?? q.price);
        if (!method || q.error || !Number.isFinite(price)) continue;
        const range = q.custom_delivery_range ?? q.delivery_range;
        const days = q.custom_delivery_time ?? q.delivery_time ?? range?.max ?? 0;
        options.push(
          this.option(method, Math.round(price * 100), { min: range?.min ?? days, max: range?.max ?? days }, "melhorenvio"),
        );
      }
      // O PAC nao atende alguns trechos (ex.: dentro da capital de SP): fica so o SEDEX, que ai e o mais barato
      if (!options.length) {
        const errors = quotes.map((q) => `${q.id}: ${q.error ?? "sem preco"}`).join("; ");
        this.logger.warn(`Melhor Envio sem opcao para o CEP ${zipCode.slice(0, 5)}*** (${errors}): usando a tabela.`);
        return null;
      }
      options.sort((a, b) => (a.method === "economico" ? 0 : 1) - (b.method === "economico" ? 0 : 1));
      this.cache.set(key, { at: Date.now(), options });
      if (this.cache.size > 500) this.cache.delete(this.cache.keys().next().value as string);
      return options;
    } catch (error) {
      this.logger.warn(`Melhor Envio indisponivel: ${(error as Error).message}`);
      return null;
    }
  }

  private quoteTable(zipCode: string, weightGrams: number): ShippingOption[] {
    const rate = RATES[zipCode[0]] ?? RATES["1"];

    // Acima de 1kg cada quilo extra encarece 20% do frete base
    const extraKilos = Math.max(0, Math.ceil(weightGrams / 1000) - 1);
    const weightFactor = 1 + extraKilos * 0.2;
    const price = (cents: number) => Math.round((cents * weightFactor) / 10) * 10;

    return [
      this.option("economico", price(rate.economico.priceCents), { min: rate.economico.days, max: rate.economico.days }, "tabela"),
      this.option("expresso", price(rate.expresso.priceCents), { min: rate.expresso.days, max: rate.expresso.days }, "tabela"),
    ];
  }
}
