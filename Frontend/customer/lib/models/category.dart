/// Named ShopCategory (not Category) because Flutter's own foundation
/// library already exports a `Category` annotation type.
class ShopCategory {
  ShopCategory({required this.id, required this.name, required this.icon, this.parentId});

  final String id;
  final String name;
  final String icon;

  /// Set on a subcategory (Shoes > Men): the id of its main category.
  final String? parentId;

  bool get isTopLevel => parentId == null;

  factory ShopCategory.fromJson(Map<String, dynamic> json) => ShopCategory(
        id: json['id'] as String,
        name: json['name'] as String,
        icon: (json['icon'] as String?) ?? 'shopping_bag',
        parentId: json['parentId'] as String?,
      );
}
