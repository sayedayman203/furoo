import { Module } from '@nestjs/common';
import { AttributesService } from './attributes.service';
import { AttributesController, PriceListsController, ProductsController, VariantsController } from './catalog.controller';
import { PriceListsService } from './price-lists.service';
import { ProductsService } from './products.service';

@Module({
  controllers: [ProductsController, VariantsController, AttributesController, PriceListsController],
  providers: [ProductsService, AttributesService, PriceListsService],
})
export class CatalogModule {}
