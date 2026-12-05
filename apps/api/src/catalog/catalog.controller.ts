import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import {
  createCategorySchema,
  createCollectionSchema,
  createColourSchema,
  createPriceListSchema,
  createProductSchema,
  createSeasonSchema,
  createSizeSchema,
  generateVariantsSchema,
  setPricesSchema,
  updateProductSchema,
  updateVariantSchema,
  type CreateProductInput,
  type GenerateVariantsInput,
  type SetPricesInput,
  type UpdateProductInput,
  type UpdateVariantInput,
} from '@mbr/shared';
import type { z } from 'zod';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RequirePermission } from '../rbac/require-permission.decorator';
import {
  AttributesService,
  type CreateCategoryInput,
  type CreateCollectionInput,
  type CreateColourInput,
  type CreateSeasonInput,
  type CreateSizeInput,
} from './attributes.service';
import { PriceListsService } from './price-lists.service';
import { ProductQuery, productQuerySchema, ProductsService } from './products.service';

@Controller('products')
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get()
  @RequirePermission('catalog.view')
  list(@Query(new ZodValidationPipe(productQuerySchema)) q: ProductQuery) {
    return this.products.list(q);
  }

  @Get(':id')
  @RequirePermission('catalog.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.products.get(id);
  }

  @Post()
  @RequirePermission('catalog.manage')
  create(@Body(new ZodValidationPipe(createProductSchema)) body: CreateProductInput) {
    return this.products.create(body);
  }

  @Patch(':id')
  @RequirePermission('catalog.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(updateProductSchema)) body: UpdateProductInput) {
    return this.products.update(id, body);
  }

  @Post(':id/variants')
  @RequirePermission('catalog.manage')
  generateVariants(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(generateVariantsSchema)) body: GenerateVariantsInput) {
    return this.products.generateVariants(id, body);
  }
}

@Controller('variants')
export class VariantsController {
  constructor(private readonly products: ProductsService) {}

  @Patch(':id')
  @RequirePermission('catalog.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(updateVariantSchema)) body: UpdateVariantInput) {
    return this.products.updateVariant(id, body);
  }
}

@Controller('catalog')
export class AttributesController {
  constructor(private readonly attributes: AttributesService) {}

  @Get('sizes')
  @RequirePermission('catalog.view')
  sizes() {
    return this.attributes.sizes();
  }

  @Post('sizes')
  @RequirePermission('catalog.manage')
  createSize(@Body(new ZodValidationPipe(createSizeSchema)) body: CreateSizeInput) {
    return this.attributes.createSize(body);
  }

  @Get('colours')
  @RequirePermission('catalog.view')
  colours() {
    return this.attributes.colours();
  }

  @Post('colours')
  @RequirePermission('catalog.manage')
  createColour(@Body(new ZodValidationPipe(createColourSchema)) body: CreateColourInput) {
    return this.attributes.createColour(body);
  }

  @Get('categories')
  @RequirePermission('catalog.view')
  categories() {
    return this.attributes.categories();
  }

  @Post('categories')
  @RequirePermission('catalog.manage')
  createCategory(@Body(new ZodValidationPipe(createCategorySchema)) body: CreateCategoryInput) {
    return this.attributes.createCategory(body);
  }

  @Get('seasons')
  @RequirePermission('catalog.view')
  seasons() {
    return this.attributes.seasons();
  }

  @Post('seasons')
  @RequirePermission('catalog.manage')
  createSeason(@Body(new ZodValidationPipe(createSeasonSchema)) body: CreateSeasonInput) {
    return this.attributes.createSeason(body);
  }

  @Get('collections')
  @RequirePermission('catalog.view')
  collections() {
    return this.attributes.collections();
  }

  @Post('collections')
  @RequirePermission('catalog.manage')
  createCollection(@Body(new ZodValidationPipe(createCollectionSchema)) body: CreateCollectionInput) {
    return this.attributes.createCollection(body);
  }
}

@Controller('price-lists')
export class PriceListsController {
  constructor(private readonly priceLists: PriceListsService) {}

  @Get()
  @RequirePermission('catalog.view')
  list() {
    return this.priceLists.list();
  }

  @Post()
  @RequirePermission('prices.manage')
  create(@Body(new ZodValidationPipe(createPriceListSchema)) body: z.infer<typeof createPriceListSchema>) {
    return this.priceLists.create(body);
  }

  @Put(':id/prices')
  @RequirePermission('prices.manage')
  setPrices(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(setPricesSchema)) body: SetPricesInput) {
    return this.priceLists.setPrices(id, body);
  }
}
