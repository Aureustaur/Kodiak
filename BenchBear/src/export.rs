use anyhow::Result;
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use crate::config::AppConfig;
use crate::db::{round2, Database};
use crate::models::Part;

pub fn sync_all(db: &Database, cfg: &AppConfig) -> Result<()> {
    write_snapshot(db, &cfg.data_dir)?;
    export_markdown_targets(db, cfg, true)?;
    Ok(())
}

pub fn sync_portable(db: &Database, cfg: &AppConfig) -> Result<()> {
    write_snapshot(db, &cfg.data_dir)?;
    export_markdown_targets(db, cfg, false)?;
    Ok(())
}

pub fn write_snapshot(db: &Database, data_dir: &Path) -> Result<()> {
    fs::create_dir_all(data_dir)?;
    let snap = db.build_snapshot()?;
    let json_bytes = serde_json::to_vec_pretty(&snap)?;
    let target = data_dir.join("snapshot.json");
    let tmp = data_dir.join(".snapshot.json.tmp");
    fs::write(&tmp, json_bytes)?;
    fs::rename(&tmp, &target)?;
    Ok(())
}

pub fn export_markdown(db: &Database, cfg: &AppConfig) -> Result<()> {
    export_markdown_targets(db, cfg, true)
}

fn export_markdown_targets(db: &Database, cfg: &AppConfig, include_docs: bool) -> Result<()> {
    let parts = db.list_parts(None, None, None, None, false)?;
    let locations = db.list_locations()?;
    let suppliers = db.list_suppliers()?;
    let valuation = db.compute_valuation()?;
    let reorder = db.compute_reorder_list()?;

    let docs_inv = cfg.docs_dir.join("inventory");
    let mut targets: Vec<&Path> = vec![cfg.inventory_dir.as_path()];
    if include_docs {
        targets.push(docs_inv.as_path());
    }
    for dir in &targets {
        fs::create_dir_all(dir)?;
    }

    // 1. Group parts by category
    let mut by_cat: BTreeMap<String, Vec<Part>> = BTreeMap::new();
    for p in parts {
        by_cat.entry(p.category.clone()).or_default().push(p);
    }

    for (cat, items) in &by_cat {
        let title = title_case_slug(cat);
        let mut md = format!(
            "---\ncategory: {cat}\nschema_version: 2\n---\n# {title}\n\n\
             | SKU | Part | Value/Spec | Package | Qty | Min | Unit Cost | Value | Location | Supplier | MPN | Projects | Link |\n\
             | --- | ---- | ---------- | ------- | --- | --- | --------- | ----- | -------- | -------- | --- | -------- | ---- |\n"
        );
        for p in items {
            let loc = p.location_code.as_deref().unwrap_or("-");
            let sup = p.primary_supplier_name.as_deref().unwrap_or("-");
            let mpn = if p.mpn.is_empty() {
                "-"
            } else {
                p.mpn.as_str()
            };
            let link = if p.product_url.is_empty() {
                "-".to_string()
            } else {
                format!("[Link]({})", p.product_url)
            };
            md.push_str(&format!(
                "| {} | {} | {} | {} | {} | {} | ${:.2} | ${:.2} | {} | {} | {} | {} | {} |\n",
                esc_cell(&p.sku),
                esc_cell(&p.name),
                esc_cell(&p.spec),
                esc_cell(&p.package),
                p.qty,
                p.min_qty,
                p.unit_cost,
                p.extended_value,
                esc_cell(loc),
                esc_cell(sup),
                esc_cell(mpn),
                esc_cell(&p.projects_tags),
                link
            ));
        }
        let detailed_items: Vec<&Part> = items
            .iter()
            .filter(|p| !p.description.trim().is_empty() || !p.notes.trim().is_empty())
            .collect();
        if !detailed_items.is_empty() {
            md.push_str("\n## Part Details & Descriptions\n\n");
            for p in detailed_items {
                md.push_str(&format!("### {} — {}\n\n", p.sku, p.name));
                if !p.description.trim().is_empty() {
                    md.push_str(p.description.trim());
                    md.push_str("\n\n");
                }
                if !p.notes.trim().is_empty() {
                    md.push_str(&format!("**Notes:** {}\n\n", p.notes.trim()));
                }
            }
        }
        let fname = format!("{}.md", cat);
        for dir in &targets {
            write_if_changed(&dir.join(&fname), &md)?;
        }
    }

    if include_docs {
        for &cat in crate::db::DEFAULT_CATEGORY_SLUGS {
            if by_cat.contains_key(cat) {
                continue;
            }
            let title = title_case_slug(cat);
            let empty_md = format!(
                "---\ncategory: {cat}\nschema_version: 2\n---\n# {title}\n\n\
                 No parts in **{title}** yet. Use **+ Add Part** above or open [Live Inventory & Barcodes](../inventory-hub.md) to add your first item.\n"
            );
            write_if_changed(&docs_inv.join(format!("{cat}.md")), &empty_md)?;
        }

        if let Ok(entries) = fs::read_dir(&docs_inv) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|s| s.to_str()) != Some("md") {
                    continue;
                }
                let fname = match path.file_name().and_then(|s| s.to_str()) {
                    Some(n) => n,
                    None => continue,
                };
                if matches!(fname, "locations.md" | "suppliers.md" | "valuation.md") {
                    continue;
                }
                let stem = fname.trim_end_matches(".md");
                if !by_cat.contains_key(stem) && !crate::db::DEFAULT_CATEGORY_SLUGS.contains(&stem)
                {
                    let _ = fs::remove_file(&path);
                }
            }
        }
    }

    // 2. locations.md
    let mut loc_md = String::from(
        "---\ntitle: Locations & Bins\n---\n# Locations & Bins\n\n\
         | Code | Name | Area | Rack | Drawer | Barcode | SKUs | Units | Value |\n\
         | ---- | ---- | ---- | ---- | ------ | ------- | ---- | ----- | ----- |\n",
    );
    for l in &locations {
        loc_md.push_str(&format!(
            "| `{}` | {} | {} | {} | {} | `{}` | {} | {} | ${:.2} |\n",
            esc_cell(&l.location.code),
            esc_cell(&l.location.name),
            esc_cell(if l.location.area.is_empty() {
                "-"
            } else {
                &l.location.area
            }),
            esc_cell(if l.location.rack.is_empty() {
                "-"
            } else {
                &l.location.rack
            }),
            esc_cell(if l.location.drawer.is_empty() {
                "-"
            } else {
                &l.location.drawer
            }),
            esc_cell(&l.location.barcode_value),
            l.part_count,
            l.total_qty,
            l.total_value
        ));
    }
    for dir in &targets {
        write_if_changed(&dir.join("locations.md"), &loc_md)?;
    }

    // 3. suppliers.md
    let mut sup_md = String::from(
        "---\ntitle: Suppliers & Vendors\n---\n# Suppliers & Vendors\n\n\
         | Supplier | Currency | Lead Time | Linked SKUs | Stock Value | Website | Shipping Notes |\n\
         | -------- | -------- | --------- | ----------- | ----------- | ------- | -------------- |\n",
    );
    for s in &suppliers {
        let web = if s.supplier.website.is_empty() {
            "-".to_string()
        } else {
            format!("[Site]({})", s.supplier.website)
        };
        sup_md.push_str(&format!(
            "| {} | {} | {}d | {} | ${:.2} | {} | {} |\n",
            esc_cell(&s.supplier.name),
            esc_cell(&s.supplier.currency),
            s.supplier.lead_time_days,
            s.part_count,
            s.total_value,
            web,
            esc_cell(if s.supplier.shipping_notes.is_empty() {
                "-"
            } else {
                &s.supplier.shipping_notes
            }),
        ));
    }
    for dir in &targets {
        write_if_changed(&dir.join("suppliers.md"), &sup_md)?;
    }

    // 4. valuation.md
    let mut val_md = format!(
        "---\ntitle: Valuation & Reorder\n---\n# Inventory Valuation & Reorder Summary\n\n\
         - **Total SKUs:** {}\n\
         - **Total Units:** {}\n\
         - **Total Inventory Value:** ${:.2}\n\
         - **Low-Stock SKUs:** {}\n\
         - **Estimated Restock Cost:** ${:.2}\n\n\
         ## Value by Category\n\n\
         | Category | SKUs | Units | Value | Low Stock |\n\
         | -------- | ---- | ----- | ----- | --------- |\n",
        valuation.total_skus,
        valuation.total_units,
        valuation.total_value,
        valuation.low_stock_skus,
        valuation.estimated_restock_cost
    );
    for c in &valuation.by_category {
        val_md.push_str(&format!(
            "| {} | {} | {} | ${:.2} | {} |\n",
            esc_cell(&c.category),
            c.sku_count,
            c.total_units,
            round2(c.total_value),
            c.low_stock_count
        ));
    }
    val_md.push_str("\n## Low-Stock Reorder Sheet\n\n");
    if reorder.is_empty() {
        val_md.push_str("All tracked parts are above minimum stock levels.\n");
    } else {
        for g in &reorder {
            val_md.push_str(&format!(
                "### {} (Est. Order Total: ${:.2})\n\n\
                 | SKU | Part | Have | Min | Order Qty | Unit Cost | Est. Cost | Bin | Supplier SKU | MPN |\n\
                 | --- | ---- | ---- | --- | --------- | --------- | --------- | --- | ------------ | --- |\n",
                g.supplier_name, g.group_total_cost
            ));
            for item in &g.items {
                val_md.push_str(&format!(
                    "| `{}` | {} | {} | {} | {} | ${:.2} | ${:.2} | {} | {} | {} |\n",
                    esc_cell(&item.sku),
                    esc_cell(&item.part_name),
                    item.qty,
                    item.min_qty,
                    item.suggested_order_qty,
                    item.unit_cost,
                    item.est_order_cost,
                    esc_cell(&item.location_code),
                    esc_cell(if item.supplier_sku.is_empty() {
                        "-"
                    } else {
                        &item.supplier_sku
                    }),
                    esc_cell(if item.mpn.is_empty() { "-" } else { &item.mpn }),
                ));
            }
            val_md.push('\n');
        }
    }
    for dir in &targets {
        write_if_changed(&dir.join("valuation.md"), &val_md)?;
    }

    // 5. Mirror projects/*.md into docs/projects/ without symlinks
    if include_docs {
        let docs_proj = cfg.docs_dir.join("projects");
        if cfg.projects_dir.is_dir() {
            fs::create_dir_all(&docs_proj)?;
            for entry in fs::read_dir(&cfg.projects_dir)? {
                let entry = entry?;
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) == Some("md") {
                    if let Some(name) = path.file_name() {
                        let content = fs::read_to_string(&path)?;
                        write_if_changed(&docs_proj.join(name), &content)?;
                    }
                }
            }
        }
    }

    Ok(())
}

fn write_if_changed(path: &Path, content: &str) -> Result<()> {
    if let Ok(existing) = fs::read_to_string(path) {
        if existing == content {
            return Ok(());
        }
    }
    fs::write(path, content)?;
    Ok(())
}

fn esc_cell(s: &str) -> String {
    s.replace('|', "\\|").replace('\n', " ")
}

fn title_case_slug(s: &str) -> String {
    crate::db::category_display_name(s)
}

pub fn build_combined_markdown(db: &Database, parts: &[Part], filtered: bool) -> Result<String> {
    let generated = chrono::Utc::now().format("%Y-%m-%d %H:%M UTC");
    let total_skus = parts.len();
    let total_units: i64 = parts.iter().map(|p| p.qty).sum();
    let total_value = round2(parts.iter().map(|p| p.extended_value).sum());
    let low_stock_skus = parts.iter().filter(|p| p.low_stock).count();
    let scope_label = if filtered {
        "Filtered View"
    } else {
        "All Inventory"
    };

    let mut md = format!(
        "# BenchBear Inventory Sheet\n\n\
         - **Generated:** {generated}\n\
         - **Scope:** {scope_label}\n\
         - **Total SKUs:** {total_skus}\n\
         - **Total Units:** {total_units}\n\
         - **Total Inventory Value:** ${total_value:.2}\n\
         - **Low-Stock SKUs:** {low_stock_skus}\n"
    );

    if !filtered {
        let valuation = db.compute_valuation()?;
        md.push_str(&format!(
            "- **Estimated Restock Cost:** ${:.2}\n",
            valuation.estimated_restock_cost
        ));
    }

    md.push_str("\n## Parts Inventory\n\n");
    if parts.is_empty() {
        md.push_str("No parts match this view.\n");
    } else {
        let mut by_cat: BTreeMap<String, Vec<&Part>> = BTreeMap::new();
        for p in parts {
            by_cat.entry(p.category.clone()).or_default().push(p);
        }

        for (cat, items) in &by_cat {
            let title = title_case_slug(cat);
            md.push_str(&format!(
                "### {title}\n\n\
                 | SKU | Part | Value/Spec | Package | Qty | Min | Unit Cost | Value | Location | Supplier | MPN | Supplier SKU | Projects | Link |\n\
                 | --- | ---- | ---------- | ------- | --- | --- | --------- | ----- | -------- | -------- | --- | ------------ | -------- | ---- |\n"
            ));
            for p in items {
                let loc = p
                    .location_code
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .unwrap_or("-");
                let sup = p
                    .primary_supplier_name
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .unwrap_or("-");
                let mpn = if p.mpn.trim().is_empty() {
                    "-"
                } else {
                    p.mpn.as_str()
                };
                let ssku = if p.supplier_sku.trim().is_empty() {
                    "-"
                } else {
                    p.supplier_sku.as_str()
                };
                let spec = if p.spec.trim().is_empty() {
                    "-"
                } else {
                    p.spec.as_str()
                };
                let pkg = if p.package.trim().is_empty() {
                    "-"
                } else {
                    p.package.as_str()
                };
                let tags = if p.projects_tags.trim().is_empty() {
                    "-"
                } else {
                    p.projects_tags.as_str()
                };
                let link = if p.product_url.trim().is_empty() {
                    "-".to_string()
                } else {
                    format!("[Link]({})", p.product_url.trim())
                };
                md.push_str(&format!(
                    "| {} | {} | {} | {} | {} | {} | ${:.2} | ${:.2} | {} | {} | {} | {} | {} | {} |\n",
                    esc_cell(&p.sku),
                    esc_cell(&p.name),
                    esc_cell(spec),
                    esc_cell(pkg),
                    p.qty,
                    p.min_qty,
                    p.unit_cost,
                    p.extended_value,
                    esc_cell(loc),
                    esc_cell(sup),
                    esc_cell(mpn),
                    esc_cell(ssku),
                    esc_cell(tags),
                    link
                ));
            }
            md.push('\n');

            let detailed: Vec<&&Part> = items
                .iter()
                .filter(|p| {
                    !p.description.trim().is_empty()
                        || !p.notes.trim().is_empty()
                        || !p.datasheet_url.trim().is_empty()
                })
                .collect();
            if !detailed.is_empty() {
                md.push_str("#### Details & Notes\n\n");
                for p in detailed {
                    let mut segments: Vec<String> = Vec::new();
                    if !p.description.trim().is_empty() {
                        segments.push(p.description.trim().replace('\r', "").replace('\n', " "));
                    }
                    if !p.notes.trim().is_empty() {
                        segments.push(format!(
                            "Notes: {}",
                            p.notes.trim().replace('\r', "").replace('\n', " ")
                        ));
                    }
                    if !p.datasheet_url.trim().is_empty() {
                        segments.push(format!("Datasheet: {}", p.datasheet_url.trim()));
                    }
                    md.push_str(&format!(
                        "- **{} — {}**: {}\n",
                        p.sku,
                        p.name,
                        segments.join(" | ")
                    ));
                }
                md.push('\n');
            }
        }
    }

    if !filtered {
        let locations = db.list_locations()?;
        if !locations.is_empty() {
            md.push_str(
                "## Storage Locations & Bins\n\n\
                 | Code | Name | Area | Rack | Drawer | Barcode | SKUs | Units | Value |\n\
                 | ---- | ---- | ---- | ---- | ------ | ------- | ---- | ----- | ----- |\n",
            );
            for l in &locations {
                md.push_str(&format!(
                    "| `{}` | {} | {} | {} | {} | `{}` | {} | {} | ${:.2} |\n",
                    esc_cell(&l.location.code),
                    esc_cell(&l.location.name),
                    esc_cell(if l.location.area.is_empty() {
                        "-"
                    } else {
                        &l.location.area
                    }),
                    esc_cell(if l.location.rack.is_empty() {
                        "-"
                    } else {
                        &l.location.rack
                    }),
                    esc_cell(if l.location.drawer.is_empty() {
                        "-"
                    } else {
                        &l.location.drawer
                    }),
                    esc_cell(&l.location.barcode_value),
                    l.part_count,
                    l.total_qty,
                    l.total_value
                ));
            }
            md.push('\n');
        }

        let suppliers = db.list_suppliers()?;
        if !suppliers.is_empty() {
            md.push_str(
                "## Suppliers & Vendors\n\n\
                 | Supplier | Currency | Lead Time | Linked SKUs | Stock Value | Website | Shipping Notes |\n\
                 | -------- | -------- | --------- | ----------- | ----------- | ------- | -------------- |\n",
            );
            for s in &suppliers {
                let web = if s.supplier.website.is_empty() {
                    "-".to_string()
                } else {
                    format!("[Site]({})", s.supplier.website)
                };
                md.push_str(&format!(
                    "| {} | {} | {}d | {} | ${:.2} | {} | {} |\n",
                    esc_cell(&s.supplier.name),
                    esc_cell(&s.supplier.currency),
                    s.supplier.lead_time_days,
                    s.part_count,
                    s.total_value,
                    web,
                    esc_cell(if s.supplier.shipping_notes.is_empty() {
                        "-"
                    } else {
                        &s.supplier.shipping_notes
                    }),
                ));
            }
            md.push('\n');
        }

        let reorder = db.compute_reorder_list()?;
        if !reorder.is_empty() {
            md.push_str("## Low-Stock Reorder List\n\n");
            for g in &reorder {
                md.push_str(&format!(
                    "### {} (Est. Order Total: ${:.2})\n\n\
                     | SKU | Part | Have | Min | Order Qty | Unit Cost | Est. Cost | Bin | Supplier SKU | MPN |\n\
                     | --- | ---- | ---- | --- | --------- | --------- | --------- | --- | ------------ | --- |\n",
                    g.supplier_name, g.group_total_cost
                ));
                for item in &g.items {
                    md.push_str(&format!(
                        "| `{}` | {} | {} | {} | {} | ${:.2} | ${:.2} | {} | {} | {} |\n",
                        esc_cell(&item.sku),
                        esc_cell(&item.part_name),
                        item.qty,
                        item.min_qty,
                        item.suggested_order_qty,
                        item.unit_cost,
                        item.est_order_cost,
                        esc_cell(&item.location_code),
                        esc_cell(if item.supplier_sku.is_empty() {
                            "-"
                        } else {
                            &item.supplier_sku
                        }),
                        esc_cell(if item.mpn.is_empty() { "-" } else { &item.mpn }),
                    ));
                }
                md.push('\n');
            }
        }

        let boms = db.list_boms()?;
        if !boms.is_empty() {
            md.push_str("## Project BOMs\n\n");
            for b in &boms {
                let status_str = if b.ready { "READY" } else { "SHORTAGE" };
                let title = if b.title.trim().is_empty() {
                    b.slug.as_str()
                } else {
                    b.title.as_str()
                };
                md.push_str(&format!(
                    "### {} ({}) — {} | Total: ${:.2}\n\n\
                     | SKU | Part | Need | Have | Shortage | Bin | Notes |\n\
                     | --- | ---- | ---- | ---- | -------- | --- | ----- |\n",
                    title, b.slug, status_str, b.total_cost
                ));
                for item in &b.items {
                    md.push_str(&format!(
                        "| `{}` | {} | {} | {} | {} | {} | {} |\n",
                        esc_cell(&item.sku),
                        esc_cell(&item.part_name),
                        item.need,
                        item.have,
                        item.shortage,
                        esc_cell(if item.location_code.is_empty() {
                            "-"
                        } else {
                            &item.location_code
                        }),
                        esc_cell(if item.notes.is_empty() {
                            "-"
                        } else {
                            &item.notes
                        }),
                    ));
                }
                md.push('\n');
            }
        }
    }

    Ok(md)
}

pub fn build_parts_csv(parts: &[Part]) -> String {
    let mut out = String::from(
        "SKU,Category,Name,Spec,Package,Qty,Min Qty,Unit Cost,Currency,Extended Value,Low Stock,Location Code,Location Name,Supplier,MPN,Supplier SKU,Projects,Description,Notes,Product URL,Datasheet URL,Barcode,Created At,Updated At\r\n",
    );
    for p in parts {
        let fields = [
            csv_cell(&p.sku),
            csv_cell(&p.category),
            csv_cell(&p.name),
            csv_cell(&p.spec),
            csv_cell(&p.package),
            p.qty.to_string(),
            p.min_qty.to_string(),
            format!("{:.2}", p.unit_cost),
            csv_cell(&p.currency),
            format!("{:.2}", p.extended_value),
            if p.low_stock { "true" } else { "false" }.to_string(),
            csv_cell(p.location_code.as_deref().unwrap_or("")),
            csv_cell(p.location_name.as_deref().unwrap_or("")),
            csv_cell(p.primary_supplier_name.as_deref().unwrap_or("")),
            csv_cell(&p.mpn),
            csv_cell(&p.supplier_sku),
            csv_cell(&p.projects_tags),
            csv_cell(&p.description),
            csv_cell(&p.notes),
            csv_cell(&p.product_url),
            csv_cell(&p.datasheet_url),
            csv_cell(&p.barcode_value),
            csv_cell(&p.created_at),
            csv_cell(&p.updated_at),
        ];
        out.push_str(&fields.join(","));
        out.push_str("\r\n");
    }
    out
}

fn csv_cell(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{UpsertBom, UpsertBomItem, UpsertLocation, UpsertPart};

    fn seed_test_db() -> Database {
        let db = Database::open_in_memory().expect("open in-memory db");
        db.upsert_location(&UpsertLocation {
            code: "BIN-A1".into(),
            name: "Main Drawer".into(),
            area: "Bench".into(),
            rack: "R1".into(),
            drawer: "D1".into(),
            description: String::new(),
            barcode_value: String::new(),
        })
        .expect("upsert location");

        db.upsert_part(&UpsertPart {
            sku: "MCU-001".into(),
            category: "microcontrollers".into(),
            name: "ESP32-S3 DevKit, Rev \"B\"".into(),
            spec: "8MB PSRAM, Wi-Fi/BLE".into(),
            package: "Module".into(),
            qty: 5,
            min_qty: 2,
            unit_cost: 6.5,
            currency: "USD".into(),
            location_code: Some("BIN-A1".into()),
            supplier_name: Some("DigiKey".into()),
            mpn: "ESP32-S3-DEVKITC-1".into(),
            supplier_sku: "DK-123".into(),
            product_url: "https://example.com/esp32".into(),
            datasheet_url: "https://example.com/esp32.pdf".into(),
            barcode_value: String::new(),
            projects_tags: "rover".into(),
            description: "Dual-core MCU board".into(),
            notes: "Line 1\nLine 2".into(),
            image_path: String::new(),
            pinout_image_path: String::new(),
            image_url: String::new(),
            pinout_image_url: String::new(),
        })
        .expect("upsert part");

        db.upsert_bom(&UpsertBom {
            slug: "rover-v1".into(),
            title: "Rover V1".into(),
            status: "active".into(),
            notes: String::new(),
            items: vec![UpsertBomItem {
                sku: "MCU-001".into(),
                qty_needed: 2,
                notes: "Main controller".into(),
            }],
        })
        .expect("upsert bom");

        db
    }

    #[test]
    fn test_build_parts_csv_escapes_rfc4180() {
        let db = seed_test_db();
        let parts = db.list_parts(None, None, None, None, false).unwrap();
        let csv = build_parts_csv(&parts);

        let lines: Vec<&str> = csv.split("\r\n").collect();
        assert!(lines[0].starts_with("SKU,Category,Name,Spec,Package,Qty,Min Qty,Unit Cost,"));
        assert!(csv.contains("\"ESP32-S3 DevKit, Rev \"\"B\"\"\""));
        assert!(csv.contains("\"8MB PSRAM, Wi-Fi/BLE\""));
        assert!(csv.contains("\"Line 1\nLine 2\""));
        assert!(csv.contains(",5,2,6.50,USD,32.50,false,BIN-A1,"));
    }

    #[test]
    fn test_build_combined_markdown_full_and_filtered() {
        let db = seed_test_db();
        let parts = db.list_parts(None, None, None, None, false).unwrap();

        let full_md = build_combined_markdown(&db, &parts, false).unwrap();
        assert!(full_md.contains("# BenchBear Inventory Sheet"));
        assert!(full_md.contains("- **Scope:** All Inventory"));
        assert!(full_md.contains("- **Total SKUs:** 1"));
        assert!(full_md.contains("- **Total Units:** 5"));
        assert!(full_md.contains("- **Total Inventory Value:** $32.50"));
        assert!(full_md.contains("### Microcontrollers"));
        assert!(full_md.contains("| MCU-001 | ESP32-S3 DevKit, Rev \"B\" |"));
        assert!(full_md.contains("#### Details & Notes"));
        assert!(full_md.contains(
            "Dual-core MCU board | Notes: Line 1 Line 2 | Datasheet: https://example.com/esp32.pdf"
        ));
        assert!(full_md.contains("## Storage Locations & Bins"));
        assert!(full_md.contains("`BIN-A1`"));
        assert!(full_md.contains("## Suppliers & Vendors"));
        assert!(full_md.contains("## Project BOMs"));
        assert!(full_md.contains("### Rover V1 (rover-v1) — READY | Total: $13.00"));

        let filtered_md = build_combined_markdown(&db, &parts, true).unwrap();
        assert!(filtered_md.contains("- **Scope:** Filtered View"));
        assert!(filtered_md.contains("### Microcontrollers"));
        assert!(!filtered_md.contains("## Storage Locations & Bins"));
        assert!(!filtered_md.contains("## Suppliers & Vendors"));
        assert!(!filtered_md.contains("## Project BOMs"));
    }
}
