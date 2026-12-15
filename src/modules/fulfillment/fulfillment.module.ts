import { Module } from "@nestjs/common";
import { FulfillmentService } from "./fulfillment.service";
import { MelhorEnvioLabelsService } from "./melhor-envio-labels.service";

/** Operacao propria: fila de producao, embalagem e postagem (Correios, etiqueta pelo Melhor Envio). */
@Module({
  providers: [FulfillmentService, MelhorEnvioLabelsService],
  exports: [FulfillmentService, MelhorEnvioLabelsService],
})
export class FulfillmentModule {}
