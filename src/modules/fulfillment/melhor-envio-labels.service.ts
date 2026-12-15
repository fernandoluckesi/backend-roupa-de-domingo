import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { AuditActorType, AuditCategory, FulfillmentStatus, InvoiceStatus, OrderStatus } from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { packageFor } from "../shipping/packages";
import { FulfillmentService, serviceCodeFor } from "./fulfillment.service";

/** Servicos do Melhor Envio usados pela loja */
const SERVICE_IDS: Record<"PAC" | "SEDEX", number> = { PAC: 1, SEDEX: 2 };
const REQUEST_TIMEOUT_MS = 20_000;
/** Status do Melhor Envio em que a etiqueta ja esta paga/gerada (nao compra de novo) */
const PURCHASED = ["released", "generated", "posted", "delivered"];
/** Status finais: nao consulta mais o rastreio */
const FINAL = ["delivered", "canceled", "cancelled", "expired", "undelivered"];
const PAID_ORDER: OrderStatus[] = [OrderStatus.PAID, OrderStatus.IN_PRODUCTION, OrderStatus.SHIPPED];

class MelhorEnvioError extends Error {}

interface TrackingInfo {
  status?: string;
  tracking?: string | null;
  melhorenvio_tracking?: string | null;
  posted_at?: string | null;
  delivered_at?: string | null;
}

const onlyDigits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");

/**
 * Etiquetas dos Correios compradas pelo Melhor Envio.
 * Pagamento aprovado -> carrinho -> compra (saldo da carteira) -> geracao. A impressao e pelo backoffice.
 * Um timer consulta o rastreio: postado leva a expedicao para "Postado" (e-mail com o codigo),
 * entregue leva para "Entregue".
 */
@Injectable()
export class MelhorEnvioLabelsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MelhorEnvioLabelsService.name);
  private timer?: NodeJS.Timeout;
  private syncing = false;
  /** Evita duas compras simultaneas do mesmo pedido (webhook repetido + clique no backoffice) */
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly fulfillment: FulfillmentService,
  ) {}

  get enabled(): boolean {
    return this.config.get<string>("melhorEnvio.token", "").length > 0;
  }

  // ---------------------------------------------------------------- compra

  /** Chamado com o pagamento aprovado. Nunca lanca: o erro fica em labelError para o backoffice. */
  async autoPurchase(orderId: string): Promise<void> {
    if (!this.enabled || !this.config.get<boolean>("melhorEnvio.autoLabel", true)) return;
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, select: { number: true } });
    if (!order) return;
    await this.purchase(order.number, "system").catch(() => undefined);
  }

  /** Coloca no carrinho, compra e gera a etiqueta. Idempotente: etiqueta ja paga nao e comprada de novo. */
  async purchase(orderNumber: string, actor: "system" | "admin" = "admin") {
    if (!this.enabled) throw new BadRequestException("Melhor Envio não configurado (token ausente).");
    const number = orderNumber.toUpperCase();
    if (this.inFlight.has(number)) throw new BadRequestException("A etiqueta deste pedido já está sendo gerada.");
    this.inFlight.add(number);
    try {
      return await this.doPurchase(number, actor);
    } finally {
      this.inFlight.delete(number);
    }
  }

  private async doPurchase(number: string, actor: "system" | "admin") {
    const order = await this.prisma.order.findUnique({
      where: { number },
      include: {
        items: { include: { variant: { select: { product: { select: { slug: true } } } } } },
        fulfillment: true,
        invoice: { select: { status: true, accessKey: true } },
      },
    });
    if (!order) throw new NotFoundException("Pedido não encontrado.");
    if (!PAID_ORDER.includes(order.status)) {
      throw new BadRequestException(`Etiqueta só para pedido pago. ${order.number} está "${order.status}".`);
    }

    // Pedido pago antes da fila existir ganha o registro de expedicao
    if (!order.fulfillment) await this.fulfillment.enqueue(order.id);
    const f = order.fulfillment ?? (await this.prisma.fulfillment.findUniqueOrThrow({ where: { orderId: order.id } }));
    if (f.melhorEnvioOrderId && PURCHASED.includes(f.melhorEnvioStatus ?? "")) {
      return { melhorEnvioOrderId: f.melhorEnvioOrderId, status: f.melhorEnvioStatus, alreadyPurchased: true };
    }

    const serviceCode = (f.serviceCode as "PAC" | "SEDEX" | null) ?? serviceCodeFor(order.shippingMethod);
    try {
      // Reaproveita o envio que ficou no carrinho (ex.: compra anterior falhou por falta de saldo)
      let meId = f.melhorEnvioOrderId && f.melhorEnvioStatus === "pending" ? f.melhorEnvioOrderId : null;
      let costCents = f.labelCostCents;
      if (!meId) {
        const volume = await this.volumeFor(order, f, serviceCode);
        const cart = await this.request<{ id: string; price?: number | string; status?: string }>(
          "POST",
          "/api/v2/me/cart",
          this.cartBody(order, serviceCode, volume),
        );
        meId = cart.id;
        costCents = cart.price != null ? Math.round(Number(cart.price) * 100) : null;
        await this.prisma.fulfillment.update({
          where: { id: f.id },
          data: { melhorEnvioOrderId: meId, melhorEnvioStatus: "pending", labelCostCents: costCents, labelError: null },
        });
      }

      await this.request("POST", "/api/v2/me/shipment/checkout", { orders: [meId] });
      await this.prisma.fulfillment.update({
        where: { id: f.id },
        data: { melhorEnvioStatus: "released", labelPurchasedAt: new Date(), labelError: null },
      });

      await this.request("POST", "/api/v2/me/shipment/generate", { orders: [meId] });
      await this.prisma.fulfillment.update({ where: { id: f.id }, data: { melhorEnvioStatus: "generated" } });

      this.audit.record({
        category: AuditCategory.FULFILLMENT,
        action: "fulfillment.label_purchased",
        ...(actor === "system" ? { actor: { type: AuditActorType.SYSTEM, id: "melhorenvio-labels" } } : {}),
        target: { type: "order", id: order.number },
        data: { provider: "melhorenvio", melhorEnvioOrderId: meId, serviceCode, costCents },
      });
      this.logger.log(`Etiqueta ${serviceCode} gerada para ${order.number} (Melhor Envio ${meId}).`);
      return { melhorEnvioOrderId: meId, status: "generated", alreadyPurchased: false };
    } catch (error) {
      const message = (error as Error).message.slice(0, 500);
      await this.prisma.fulfillment.update({ where: { id: f.id }, data: { labelError: message } });
      this.logger.error(`Etiqueta de ${order.number} falhou: ${message}`);
      this.audit.record({
        category: AuditCategory.FULFILLMENT,
        action: "fulfillment.label_failed",
        ...(actor === "system" ? { actor: { type: AuditActorType.SYSTEM, id: "melhorenvio-labels" } } : {}),
        target: { type: "order", id: order.number },
        data: { provider: "melhorenvio", reason: message },
      });
      throw new BadRequestException(`Melhor Envio: ${message}`);
    }
  }

  /** Link do PDF da etiqueta (valido por pouco tempo no Melhor Envio). Marca como impressa. */
  async printUrl(orderNumber: string): Promise<{ url: string }> {
    const f = await this.labelOf(orderNumber);
    if (!PURCHASED.includes(f.melhorEnvioStatus ?? "")) {
      throw new BadRequestException("A etiqueta ainda não foi comprada e gerada.");
    }
    try {
      const res = await this.request<{ url: string }>("POST", "/api/v2/me/shipment/print", {
        mode: "private",
        orders: [f.melhorEnvioOrderId],
      });
      await this.prisma.fulfillment.update({ where: { id: f.id }, data: { labelPrintedAt: new Date() } });
      return { url: res.url };
    } catch (error) {
      throw new BadRequestException(`Melhor Envio: ${(error as Error).message}`);
    }
  }

  /** Cancela a etiqueta ainda nao postada (o valor volta para a carteira do Melhor Envio). */
  async cancel(orderNumber: string, reason = "Pedido cancelado ou estornado"): Promise<{ canceled: boolean }> {
    const f = await this.labelOf(orderNumber);
    if (["posted", "delivered"].includes(f.melhorEnvioStatus ?? "")) {
      throw new BadRequestException("A etiqueta já foi postada e não pode ser cancelada.");
    }
    if (f.melhorEnvioStatus === "canceled") return { canceled: true };
    try {
      if (f.melhorEnvioStatus === "pending") {
        await this.request("DELETE", `/api/v2/me/cart/${f.melhorEnvioOrderId}`);
      } else {
        await this.request("POST", "/api/v2/me/shipment/cancel", {
          order: { id: f.melhorEnvioOrderId, reason_id: "2", description: reason.slice(0, 255) },
        });
      }
    } catch (error) {
      throw new BadRequestException(`Melhor Envio: ${(error as Error).message}`);
    }
    await this.prisma.fulfillment.update({
      where: { id: f.id },
      data: { melhorEnvioStatus: "canceled", labelError: null },
    });
    this.audit.record({
      category: AuditCategory.FULFILLMENT,
      action: "fulfillment.label_canceled",
      target: { type: "order", id: orderNumber.toUpperCase() },
      data: { provider: "melhorenvio", melhorEnvioOrderId: f.melhorEnvioOrderId, reason },
    });
    return { canceled: true };
  }

  /** Pedido estornado/cancelado: cancela a etiqueta que ainda nao foi postada. Nunca lanca. */
  async cancelIfUnused(orderId: string): Promise<void> {
    const f = await this.prisma.fulfillment.findUnique({
      where: { orderId },
      select: { melhorEnvioOrderId: true, melhorEnvioStatus: true, order: { select: { number: true } } },
    });
    if (!f?.melhorEnvioOrderId || ["posted", "delivered", "canceled"].includes(f.melhorEnvioStatus ?? "")) return;
    await this.cancel(f.order.number).catch((error) => {
      this.logger.error(`Cancelamento da etiqueta de ${f.order.number} falhou: ${(error as Error).message}`);
    });
  }

  private async labelOf(orderNumber: string) {
    const order = await this.prisma.order.findUnique({
      where: { number: orderNumber.toUpperCase() },
      select: { fulfillment: true },
    });
    if (!order) throw new NotFoundException("Pedido não encontrado.");
    const f = order.fulfillment;
    if (!f?.melhorEnvioOrderId) throw new BadRequestException("Este pedido não tem etiqueta do Melhor Envio.");
    return f;
  }

  // ---------------------------------------------------------------- rastreio

  onModuleInit() {
    const minutes = this.config.get<number>("melhorEnvio.trackingSyncMinutes", 60);
    if (process.env.NODE_ENV === "test" || !this.enabled || !(minutes > 0)) return;
    const run = () => void this.syncTracking().catch((e: Error) => this.logger.error(`Rastreio falhou: ${e.message}`));
    this.timer = setTimeout(() => {
      run();
      this.timer = setInterval(run, minutes * 60_000);
      this.timer.unref();
    }, 2 * 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearTimeout(this.timer);
  }

  /** Consulta o rastreio das etiquetas em aberto e avanca a expedicao (postado/entregue). */
  async syncTracking(): Promise<{ checked: number; shipped: number; delivered: number }> {
    if (!this.enabled || this.syncing) return { checked: 0, shipped: 0, delivered: 0 };
    this.syncing = true;
    try {
      const open = await this.prisma.fulfillment.findMany({
        where: {
          melhorEnvioOrderId: { not: null },
          OR: [{ melhorEnvioStatus: null }, { melhorEnvioStatus: { notIn: [...FINAL, "pending"] } }],
          order: { status: { in: PAID_ORDER } },
        },
        select: { id: true, melhorEnvioOrderId: true, status: true, order: { select: { number: true } } },
        take: 200,
      });
      let shipped = 0;
      let delivered = 0;
      for (let i = 0; i < open.length; i += 50) {
        const chunk = open.slice(i, i + 50);
        const result = await this.request<Record<string, TrackingInfo>>("POST", "/api/v2/me/shipment/tracking", {
          orders: chunk.map((f) => f.melhorEnvioOrderId),
        });
        for (const f of chunk) {
          const info = result?.[f.melhorEnvioOrderId!];
          if (!info) continue;
          const status = info.status ?? null;
          const tracking = (info.tracking ?? "").replace(/\s+/g, "").toUpperCase() || null;
          await this.prisma.fulfillment.update({
            where: { id: f.id },
            data: { melhorEnvioStatus: status, trackingSyncedAt: new Date() },
          });
          if (status === "posted" || status === "delivered") {
            const moved = await this.fulfillment.applyCarrierStatus(f.order.number, {
              status: status === "delivered" ? FulfillmentStatus.DELIVERED : FulfillmentStatus.SHIPPED,
              trackingCode: tracking,
              postedAt: info.posted_at ? new Date(info.posted_at) : null,
              deliveredAt: info.delivered_at ? new Date(info.delivered_at) : null,
            });
            if (moved === FulfillmentStatus.SHIPPED) shipped++;
            if (moved === FulfillmentStatus.DELIVERED) delivered++;
          } else if (tracking) {
            await this.fulfillment.applyCarrierStatus(f.order.number, { status: null, trackingCode: tracking });
          }
        }
      }
      if (open.length) this.logger.log(`Rastreio: ${open.length} etiqueta(s), ${shipped} postada(s), ${delivered} entregue(s).`);
      return { checked: open.length, shipped, delivered };
    } finally {
      this.syncing = false;
    }
  }

  // ---------------------------------------------------------------- montagem

  private cartBody(
    order: {
      number: string;
      customerEmail: string;
      customerPhone: string | null;
      customerDocument: string | null;
      shippingRecipient: string;
      shippingZipCode: string;
      shippingStreet: string;
      shippingNumber: string;
      shippingComplement: string | null;
      shippingDistrict: string;
      shippingCity: string;
      shippingState: string;
      subtotalCents: number;
      discountCents: number;
      items: { productName: string; variantLabel: string; quantity: number; unitPriceCents: number }[];
      invoice: { status: InvoiceStatus; accessKey: string | null } | null;
    },
    serviceCode: "PAC" | "SEDEX",
    volume: { height: number; width: number; length: number; weight: number },
  ) {
    const sender = this.config.get("sender") as Record<string, string>;
    const senderDoc = onlyDigits(sender.document);
    const missing = [
      ["SENDER_NAME", sender.name],
      ["SENDER_PHONE", sender.phone],
      ["SENDER_DOCUMENT (CPF ou CNPJ)", senderDoc.length === 11 || senderDoc.length === 14 ? senderDoc : ""],
      ["SENDER_STREET", sender.street],
      ["SENDER_NUMBER", sender.number],
      ["SENDER_DISTRICT", sender.district],
      ["SENDER_CITY", sender.city],
      ["SENDER_STATE", sender.state],
      ["SENDER_ZIP_CODE", sender.zipCode],
    ]
      .filter(([, v]) => !v)
      .map(([k]) => k);
    if (missing.length) throw new MelhorEnvioError(`Remetente incompleto no servidor: ${missing.join(", ")}.`);

    const recipientDoc = onlyDigits(order.customerDocument);
    const invoiceKey = order.invoice?.status === InvoiceStatus.ISSUED ? order.invoice.accessKey : null;
    if (!invoiceKey && recipientDoc.length !== 11) {
      throw new MelhorEnvioError("CPF do cliente ausente: obrigatório na declaração de conteúdo.");
    }
    const declared = Math.max(order.subtotalCents - order.discountCents, 0) / 100;

    return {
      service: SERVICE_IDS[serviceCode],
      from: {
        name: sender.name,
        phone: onlyDigits(sender.phone),
        email: sender.email,
        ...(senderDoc.length === 14 ? { company_document: senderDoc } : { document: senderDoc }),
        address: sender.street,
        complement: sender.complement || undefined,
        number: sender.number,
        district: sender.district,
        city: sender.city,
        state_abbr: sender.state,
        country_id: "BR",
        postal_code: onlyDigits(sender.zipCode),
      },
      to: {
        name: order.shippingRecipient,
        phone: onlyDigits(order.customerPhone) || undefined,
        email: order.customerEmail,
        ...(recipientDoc ? { document: recipientDoc } : {}),
        address: order.shippingStreet,
        complement: order.shippingComplement || undefined,
        number: order.shippingNumber,
        district: order.shippingDistrict,
        city: order.shippingCity,
        state_abbr: order.shippingState,
        country_id: "BR",
        postal_code: onlyDigits(order.shippingZipCode),
      },
      products: order.items.map((i) => ({
        name: `${i.productName} (${i.variantLabel})`.slice(0, 255),
        quantity: i.quantity,
        unitary_value: i.unitPriceCents / 100,
      })),
      volumes: [volume],
      options: {
        insurance_value: declared,
        receipt: false,
        own_hand: false,
        reverse: false,
        // Sem NF-e o envio sai com declaracao de conteudo
        non_commercial: !invoiceKey,
        ...(invoiceKey ? { invoice: { key: invoiceKey } } : {}),
        platform: "Roupa de Domingo",
        tags: [{ tag: order.number, url: null }],
      },
    };
  }

  /**
   * Volume unico (Correios): medidas do pacote salvas no backoffice; senao, o pacote que o
   * Melhor Envio monta na cotacao; senao, uma estimativa pelas embalagens de cada peca.
   */
  private async volumeFor(
    order: {
      shippingZipCode: string;
      items: { quantity: number; unitPriceCents: number; variant: { product: { slug: string } } | null }[];
    },
    f: { packageWeightGrams: number | null; packageLengthCm: number | null; packageWidthCm: number | null; packageHeightCm: number | null },
    serviceCode: "PAC" | "SEDEX",
  ) {
    const items = order.items.map((i) => ({ ...packageFor(i.variant?.product.slug), quantity: i.quantity, price: i.unitPriceCents }));
    const estimatedWeight = items.reduce((s, i) => s + i.weightGrams * i.quantity, 0);

    if (f.packageLengthCm && f.packageWidthCm && f.packageHeightCm) {
      return {
        height: f.packageHeightCm,
        width: f.packageWidthCm,
        length: f.packageLengthCm,
        weight: (f.packageWeightGrams ?? estimatedWeight) / 1000,
      };
    }

    try {
      const quotes = await this.request<
        { id: number; error?: string; packages?: { weight: string | number; dimensions: { height: number; width: number; length: number } }[] }[]
      >("POST", "/api/v2/me/shipment/calculate", {
        from: { postal_code: onlyDigits(this.config.get<string>("sender.zipCode", "")) },
        to: { postal_code: onlyDigits(order.shippingZipCode) },
        products: items.map((i, index) => ({
          id: String(index),
          width: i.widthCm,
          height: i.heightCm,
          length: i.lengthCm,
          weight: i.weightGrams / 1000,
          insurance_value: i.price / 100,
          quantity: i.quantity,
        })),
        options: { receipt: false, own_hand: false },
        services: String(SERVICE_IDS[serviceCode]),
      });
      // Com um unico servico o Melhor Envio devolve o objeto, nao a lista
      const pkg = (Array.isArray(quotes) ? quotes : [quotes]).find((q) => q.id === SERVICE_IDS[serviceCode] && !q.error)?.packages;
      if (pkg?.length === 1) {
        const d = pkg[0].dimensions;
        return {
          height: Number(d.height),
          width: Number(d.width),
          length: Number(d.length),
          weight: f.packageWeightGrams ? f.packageWeightGrams / 1000 : Number(pkg[0].weight),
        };
      }
    } catch (error) {
      this.logger.warn(`Cotacao para montar o volume falhou: ${(error as Error).message}`);
    }

    // Estimativa: pecas empilhadas na maior base
    return {
      height: Math.min(items.reduce((s, i) => s + i.heightCm * i.quantity, 0), 100),
      width: Math.max(...items.map((i) => i.widthCm)),
      length: Math.max(...items.map((i) => i.lengthCm)),
      weight: (f.packageWeightGrams ?? estimatedWeight) / 1000,
    };
  }

  // ---------------------------------------------------------------- http

  private async request<T = unknown>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
    const baseUrl = this.config.get<string>("melhorEnvio.baseUrl", "https://melhorenvio.com.br");
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.config.get<string>("melhorEnvio.token", "")}`,
        "User-Agent": `Roupa de Domingo (${this.config.get<string>("melhorEnvio.contactEmail", "")})`,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!response.ok || (data && data.error && typeof data.error === "string")) {
      throw new MelhorEnvioError(this.errorMessage(response.status, data, text));
    }
    return data as T;
  }

  private errorMessage(status: number, data: any, text: string): string {
    if (status === 401) return "token recusado (401). Confira o token e as permissões dele.";
    const parts: string[] = [];
    if (data?.message) parts.push(String(data.message));
    if (typeof data?.error === "string") parts.push(data.error);
    if (data?.errors && typeof data.errors === "object") {
      for (const [field, messages] of Object.entries(data.errors)) {
        parts.push(`${field}: ${Array.isArray(messages) ? messages.join(" ") : String(messages)}`);
      }
    }
    return parts.length ? parts.join(" | ") : `HTTP ${status}: ${text.slice(0, 200)}`;
  }
}
