import { Body, Controller, NotFoundException, Post } from "@nestjs/common";
import {
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from "@nestjs/swagger";
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
} from "class-validator";
import { PrismaService } from "../../prisma/prisma.service";
import type { ShippingItem } from "./packages";
import { ShippingService } from "./shipping.service";

class QuoteShippingDto {
  @ApiProperty({ example: "01310100" })
  @Matches(/^\d{5}-?\d{3}$/, { message: "CEP invalido." })
  zipCode: string;

  @ApiPropertyOptional({ description: "Ignorado (o peso vem da embalagem de cada tipo de peca). Mantido por compatibilidade" })
  @IsOptional()
  @IsInt()
  @Min(1)
  weightGrams?: number;

  @ApiPropertyOptional({
    description: "Subtotal em centavos (para frete gratis)",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  subtotalCents?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cartId?: string;

  @ApiPropertyOptional({
    description:
      "Variante do produto (pagina de produto). Com ela, peso e subtotal vem do catalogo",
  })
  @IsOptional()
  @IsUUID()
  variantId?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(99)
  quantity?: number;
}

@ApiTags("shipping")
@Controller("shipping")
export class ShippingController {
  constructor(
    private readonly shipping: ShippingService,
    private readonly prisma: PrismaService,
  ) {}

  @Post("quote")
  @ApiOperation({
    summary:
      "Cota frete por CEP (Correios via Melhor Envio, ou tabela de reserva). Com variantId usa o tipo de peca e o preco do catalogo",
  })
  async quote(@Body() dto: QuoteShippingDto) {
    let subtotalCents = dto.subtotalCents ?? 0;
    // Sem variante: uma camiseta de valor declarado igual ao subtotal (cotacao avulsa)
    let items: ShippingItem[] = [{ productSlug: null, quantity: 1, unitPriceCents: subtotalCents }];

    if (dto.variantId) {
      const variant = await this.prisma.productVariant.findUnique({
        where: { id: dto.variantId },
        select: { priceCents: true, product: { select: { slug: true } } },
      });
      if (!variant) throw new NotFoundException("Variante nao encontrada.");
      const quantity = dto.quantity ?? 1;
      items = [{ productSlug: variant.product.slug, quantity, unitPriceCents: variant.priceCents }];
      subtotalCents = variant.priceCents * quantity;
    }

    return {
      zipCode: dto.zipCode,
      freeShippingThresholdCents: this.shipping.freeShippingThresholdCents,
      options: await this.shipping.quote(
        dto.zipCode,
        items,
        subtotalCents,
      ),
    };
  }
}
